import { AppError } from '../../utils/AppError.js';
import { MAX_CHAT_MESSAGE_LENGTH } from '../../models/ChatMessage.js';

export { MAX_CHAT_MESSAGE_LENGTH };

/**
 * Validates and sanitizes client input for fan chat messages.
 * Expected payload: { "text": "Great shot!" }
 * Enforces non-empty trimmed string up to 300 characters and strips any
 * client-supplied identity, match, role, or timestamp fields.
 */
export const validateChatMessageInput = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('Message payload must be a JSON object', 400);
  }

  if (typeof input.text !== 'string') {
    throw new AppError('Message text must be a string', 400);
  }

  const trimmed = input.text.trim();
  if (trimmed.length === 0) {
    throw new AppError('Message cannot be empty', 400);
  }

  if (trimmed.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new AppError(
      `Message must not exceed ${MAX_CHAT_MESSAGE_LENGTH} characters`,
      400
    );
  }

  return { text: trimmed };
};
