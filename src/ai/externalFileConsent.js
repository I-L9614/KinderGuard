import { createHash } from 'node:crypto';

export const externalFileConsentError = (body, file) => {
  const digest = createHash('sha256').update(file.buffer).digest('hex');
  if (body?.consentExternal === 'true' && body?.externalFileSha256 === digest) return null;
  return { code: 'external_file_consent_required', message: 'קריאת הקובץ שולחת אותו ל-Claude (Anthropic). יש לאשר שליחה של הקובץ הזה לפני הקריאה.' };
};
