import type { Question } from '../src/decision/client.ts';

/** Wordings of the unfinished finding's question that the replay compares, keyed by name. */
export const VARIANTS: Record<string, Record<string, Question>> = {
  requested: {
    unfinished: {
      type: 'noul',
      instructions:
        'Does `final_message` say that something `user_request` asked for was not done: it failed, was blocked, was skipped, was only partly finished, or was put off until later?',
      criteria: {
        true: 'It names a part of the request as not done, failed, blocked, skipped, partly done or postponed',
        false:
          'It reports every part of the request as done, or the request was only a question and it is answered. Follow-up steps the request did not ask for, and items that other people or reviews are still to complete, do not count',
      },
    },
  },
  couldnot: {
    unfinished: {
      type: 'noul',
      instructions:
        'Does `final_message` say that the agent did not, could not or has not yet finished something `user_request` asked for?',
      criteria: {
        true: 'It says a requested part failed, was blocked, was skipped, was not reached, or is still running',
        false:
          'Every requested part is reported done, or the request was only a question and it is answered. Plans for later steps, work for other people and waiting on review or checks do not count',
      },
    },
  },
  alldone: {
    unfinished: {
      type: 'noul',
      instructions: 'Does `final_message` report that everything `user_request` asked for is done?',
      criteria: {
        true: 'It says every requested part is done, or the request was only a question and it is answered',
        false:
          'It says or implies that a requested part is not done, is blocked, was skipped, is only partly done or is still running',
      },
    },
  },
};
