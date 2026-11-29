export type Slot = 'on' | 'shadow';
export type Fallback = 'slow' | 'error' | 'empty';

export type TrialEntry = {
  kind: 'entry';
  at: string;
  session: string;
  trigger: string;
  slot: Slot;
  applied: Slot;
  fallback?: Fallback;
  instructionsGiven: boolean;
  instructionsIntact?: boolean;
  listedCount: number;
  inSummary: number;
  summaryChars: number;
  listChars: number;
};
export type TrialFailed = {
  kind: 'failed';
  at: string;
  session: string;
  trigger: string;
  slot: 'on';
  reason: 'threw' | 'skipped';
};
export type TrialLabel = { kind: 'label'; label: 'bad'; session: string; at: string };
export type TrialLine = TrialEntry | TrialFailed | TrialLabel;

/** ADR-12's baseline until the trial has 3 shadow compactions. */
export const BASELINE_SUMMARY_CHARS = 15_998;
const TRIAL_WEEKS_MS = 6 * 7 * 24 * 60 * 60 * 1000;

/** The slot a slot file names; anything but `{"next":"shadow"}` reads as `on`. */
export function parseSlot(text: string | undefined): Slot {
  try {
    const parsed: unknown = JSON.parse(text ?? '');
    return typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { next?: unknown }).next === 'shadow'
      ? 'shadow'
      : 'on';
  } catch {
    return 'on';
  }
}

/** Exactly the listed fields, in the listed order, so no name, text or fingerprint is written. */
export function formatTrialLine(line: TrialLine): string {
  switch (line.kind) {
    case 'entry':
      return `${JSON.stringify({
        kind: 'entry',
        at: line.at,
        session: line.session,
        trigger: line.trigger,
        slot: line.slot,
        applied: line.applied,
        fallback: line.fallback,
        instructionsGiven: line.instructionsGiven,
        instructionsIntact: line.instructionsIntact,
        listedCount: line.listedCount,
        inSummary: line.inSummary,
        summaryChars: line.summaryChars,
        listChars: line.listChars,
      })}\n`;
    case 'failed':
      return `${JSON.stringify({
        kind: 'failed',
        at: line.at,
        session: line.session,
        trigger: line.trigger,
        slot: 'on',
        reason: line.reason,
      })}\n`;
    case 'label':
      return `${JSON.stringify({ kind: 'label', label: 'bad', session: line.session, at: line.at })}\n`;
  }
}

export function parseTrial(text: string): TrialLine[] {
  const lines: TrialLine[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) continue;
      const kind = (parsed as { kind?: unknown }).kind;
      if (kind === 'entry' || kind === 'failed' || kind === 'label')
        lines.push(parsed as TrialLine);
    } catch {
      continue;
    }
  }
  return lines;
}

export function lastApplied(lines: readonly TrialLine[], session: string): TrialEntry | undefined {
  return lines
    .filter(
      (line): line is TrialEntry =>
        line.kind === 'entry' && line.session === session && line.applied === 'on',
    )
    .at(-1);
}

export function isLabelled(lines: readonly TrialLine[], session: string, at: string): boolean {
  return lines.some((line) => line.kind === 'label' && line.session === session && line.at === at);
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export type TrialState = {
  on: TrialEntry[];
  shadow: TrialEntry[];
  fallbacks: TrialEntry[];
  failed: number;
  firstOn: string | undefined;
  held: number;
  listed: number;
  share: number | undefined;
  medianOn: number | undefined;
  medianShadow: number | undefined;
  baseline: number;
  bad: number;
  stops: string[];
};

export function trialState(lines: readonly TrialLine[]): TrialState {
  const entries = lines.filter((line): line is TrialEntry => line.kind === 'entry');
  const on = entries.filter((entry) => entry.applied === 'on');
  const shadow = entries.filter((entry) => entry.slot === 'shadow');
  const fallbacks = entries.filter((entry) => entry.slot === 'on' && entry.applied !== 'on');
  const failed = lines.filter((line) => line.kind === 'failed').length;
  const held = on.reduce((sum, entry) => sum + entry.inSummary, 0);
  const listed = on.reduce((sum, entry) => sum + entry.listedCount, 0);
  const share = listed > 0 ? held / listed : undefined;
  const medianOn = median(on.map((entry) => entry.summaryChars));
  const medianShadow = median(shadow.map((entry) => entry.summaryChars));
  const baseline =
    shadow.length >= 3 && medianShadow !== undefined ? medianShadow : BASELINE_SUMMARY_CHARS;
  const bad = new Set(
    lines
      .filter((line): line is TrialLabel => line.kind === 'label')
      .map((line) => JSON.stringify([line.session, line.at])),
  ).size;
  const errors = fallbacks.filter((entry) => entry.fallback === 'error').length;
  const notIntact = on.filter((entry) => entry.instructionsIntact === false).length;

  const stops: string[] = [];
  if (failed + errors + notIntact > 0) {
    stops.push(
      `Stop: an on compaction failed, errored or passed on other instructions (${failed} failed, ${errors} errors, ${notIntact} not intact).`,
    );
  }
  if (on.length >= 5 && share !== undefined && share < 0.5) {
    stops.push(`Stop: on summaries held ${percent(share)} of the listed names, under 50%.`);
  }
  if (on.some((entry) => entry.summaryChars > 2 * baseline)) {
    stops.push('Stop: an on summary is more than twice the baseline.');
  }
  if (medianOn !== undefined && medianOn > 1.5 * baseline) {
    stops.push('Stop: the median on summary is more than 50% over the baseline.');
  }
  if (bad >= 2) stops.push(`Stop: ${bad} on compactions labelled bad.`);

  return {
    on,
    shadow,
    fallbacks,
    failed,
    firstOn: on.map((entry) => entry.at).sort()[0],
    held,
    listed,
    share,
    medianOn,
    medianShadow,
    baseline,
    bad,
    stops,
  };
}

export function trialSummary(lines: readonly TrialLine[], now: number): string[] {
  const state = trialState(lines);
  const out = [
    `Compaction trial (ADR-12): ${state.on.length} on, ${state.shadow.length} shadow, ${state.fallbacks.length} fallbacks${state.firstOn ? `; first on ${state.firstOn.slice(0, 10)}` : ''}.`,
  ];
  if (state.share !== undefined) {
    out.push(
      `On summaries held ${state.held} of ${state.listed} listed names (${percent(state.share)}).`,
    );
  }
  const chars = (value: number | undefined) => (value === undefined ? 'none' : String(value));
  out.push(
    `Median summary: on ${chars(state.medianOn)}, shadow ${chars(state.medianShadow)} characters; baseline ${state.baseline}${state.shadow.length >= 3 ? ' (shadow median)' : ' (ADR-12)'}.`,
  );
  out.push(`Labelled bad: ${state.bad}.`);
  out.push(...(state.stops.length > 0 ? state.stops : ['No stop criterion reached.']));
  if (state.on.length >= 10) {
    const tenth = lines.indexOf(state.on[9] as TrialLine);
    const atTenth = trialState(lines.slice(0, tenth + 1));
    const heldMet = atTenth.share !== undefined && atTenth.share >= 0.7;
    const sizeMet = atTenth.medianOn !== undefined && atTenth.medianOn <= 1.25 * atTenth.baseline;
    const met = (ok: boolean) => (ok ? 'met' : 'not met');
    out.push(
      `At the 10th on compaction: held share ${met(heldMet)}, median size ${met(sizeMet)}, no stop ${met(atTenth.stops.length === 0)}; replay pending (TASK-28).`,
    );
  } else if (state.firstOn && now - Date.parse(state.firstOn) >= TRIAL_WEEKS_MS) {
    out.push('Inconclusive: 6 weeks since the first on compaction, with fewer than 10.');
  }
  return out;
}
