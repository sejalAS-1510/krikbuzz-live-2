import mongoose from 'mongoose';

export const MAX_CHAT_MESSAGE_LENGTH = 300;

const chatMessageSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    text: {
      type: String,
      required: [true, 'Message text is required'],
      trim: true,
      minlength: [1, 'Message cannot be empty'],
      maxlength: [
        MAX_CHAT_MESSAGE_LENGTH,
        `Message must not exceed ${MAX_CHAT_MESSAGE_LENGTH} characters`,
      ],
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

// Supports efficient deterministic retrieval of the latest N messages per match
// (queried descending by createdAt + _id, then reversed chronologically).
// Intentionally no TTL index — chat history is retained persistently.
chatMessageSchema.index({ matchId: 1, createdAt: -1, _id: -1 });

const ChatMessage =
  mongoose.models.ChatMessage || mongoose.model('ChatMessage', chatMessageSchema);

export default ChatMessage;
