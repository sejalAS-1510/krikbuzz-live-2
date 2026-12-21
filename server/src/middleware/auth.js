import mongoose from 'mongoose';
import User, { toSafeUser } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { verifyAuthToken } from '../utils/jwt.js';

const extractBearerToken = (authorizationHeader) => {
  if (typeof authorizationHeader !== 'string') {
    return null;
  }

  const parts = authorizationHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1].trim()) {
    return null;
  }

  return parts[1].trim();
};

export const authenticate = async (req, _res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      throw new AppError('Authentication required', 401);
    }

    const payload = verifyAuthToken(token);
    if (typeof payload?.sub !== 'string' || !mongoose.Types.ObjectId.isValid(payload.sub)) {
      throw new AppError('Invalid or expired token', 401);
    }

    const user = await User.findById(payload.sub).select('name email role');
    if (!user) {
      throw new AppError('Invalid or expired token', 401);
    }

    // Always derive identity and role from the database record, never from client input
    req.user = toSafeUser(user);
    next();
  } catch (error) {
    next(error);
  }
};

export const requireRole = (...allowedRoles) => (req, _res, next) => {
  if (!req.user) {
    next(new AppError('Authentication required', 401));
    return;
  }

  if (!allowedRoles.includes(req.user.role)) {
    next(new AppError('Forbidden: insufficient permissions', 403));
    return;
  }

  next();
};
