import { describe, expect, it } from 'vitest';
import { taskConversation } from '../frontend/taskConversation.js';
describe('Hebrew task replies', () => {
  it('recognizes concrete task questions, ordinal claims and normal date phrasings', () => {
    expect(taskConversation('מה נשאר לי לעשות?', 'Manager')).toEqual({ kind: 'list' });
    expect(taskConversation('תסגור את זה', 'Manager')).toMatchObject({ kind: 'reference', action: 'close', ordinal: null });
    expect(taskConversation('סגור את משימה 2', 'Manager')).toMatchObject({ action: 'close', ordinal: 2 });
    expect(taskConversation('תדחה את הראשונה למחר ב-9:30', 'Admin')).toMatchObject({ action: 'update', ordinal: 1, relative: 'tomorrow', time: '9:30' });
  });
  it('explains using role and source screen; leaves unrelated and unsafe guesses alone', () => {
    expect(taskConversation('איפה מעדכנים משימה?', 'Manager')).toMatchObject({ kind: 'help', source: 'משימות', text: expect.stringContaining('רק למנהל החשבון') });
    expect(taskConversation('מי יכול להקצות משימות?', 'Admin')).toMatchObject({ kind: 'help', source: 'משימות', text: expect.stringContaining('להקצות אותה למשתמשים בחשבון') });
    expect(taskConversation('תסגור את השיק הזה', 'Admin')).toBeNull();
    expect(taskConversation('תעדכן את הראשונה', 'Admin')).toMatchObject({ kind: 'clarify' });
    expect(taskConversation('אל תסגור את הראשונה', 'Admin')).toMatchObject({ kind: 'clarify' });
  });
});
