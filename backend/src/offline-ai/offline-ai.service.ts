export type OfflineAiMode = 'reply_only' | 'approved_initiation' | 'disabled';

export interface OfflineAiDecision {
  action: 'reply' | 'escalate' | 'decline';
  reason: string;
  reply?: string;
}

const escalationPatterns =
  /\b(money|pay|transfer|loan|borrow|medical|doctor|legal|lawyer|sue|promise|agree|buy|purchase|relationship|breakup|opinion)\b/i;

export class OfflineAiService {
  decide(mode: OfflineAiMode, authorized: boolean, incomingText: string): OfflineAiDecision {
    if (mode === 'disabled') {
      return { action: 'decline', reason: 'Offline AI is disabled.' };
    }
    if (!authorized) {
      return { action: 'decline', reason: 'This conversation is not authorized.' };
    }
    if (!incomingText.trim()) {
      return { action: 'escalate', reason: 'The incoming message has no usable text.' };
    }
    if (escalationPatterns.test(incomingText)) {
      return { action: 'escalate', reason: 'The message may be sensitive or consequential.' };
    }

    const greeting = /\b(hi|hello|hey|good morning|good evening)\b/i.test(incomingText);
    if (greeting) {
      return {
        action: 'reply',
        reason: 'Routine authorized greeting.',
        reply: 'Hi — this is an AI assistant. I’ll let them know you sent a message.',
      };
    }

    return { action: 'escalate', reason: 'No sufficiently confident or low-risk response was identified.' };
  }
}
