import bcrypt from 'bcrypt';
import User, { toSafeUser } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { signAuthToken } from '../utils/jwt.js';
import {
  MAX_PASSWORD_BYTES,
  validateLoginInput,
  validateSignupInput,
} from '../utils/validation.js';

const BCRYPT_SALT_ROUNDS = 12;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

export const signup = async (req, res, next) => {
  try {
    const { name, email, password } = validateSignupInput(req.body);
    const hashedPassword = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

    // Public signup always assigns the 'fan' role regardless of request body fields
    const user = await User.create({
      name,
      email,
      password: hashedPassword,
      role: 'fan',
    });

    const token = signAuthToken(user);

    res.status(201).json({
      token,
      user: toSafeUser(user),
    });
  } catch (error) {
    if (error?.code === 11000) {
      next(new AppError('An account with this email already exists', 409));
      return;
    }
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { email, password } = validateLoginInput(req.body);

    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
      throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
    }

    const user = await User.findOne({ email }).select('+password');
    if (!user) {
      throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
    }

    const token = signAuthToken(user);

    res.status(200).json({
      token,
      user: toSafeUser(user),
    });
  } catch (error) {
    next(error);
  }
};

export const getMe = (req, res) => {
  res.status(200).json({ user: req.user });
};
