import bcrypt from 'bcrypt';
import { env } from '../config/env.js';
import { connectDB, disconnectDB } from '../config/db.js';
import User from '../models/User.js';
import { validateSignupInput } from '../utils/validation.js';

const BCRYPT_SALT_ROUNDS = 12;

const createAdmin = async () => {
  const adminName = process.env.ADMIN_NAME;
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI must be configured to create an admin account.');
  }

  if (!adminName || !adminEmail || !adminPassword) {
    throw new Error(
      'ADMIN_NAME, ADMIN_EMAIL, and ADMIN_PASSWORD environment variables are required.'
    );
  }

  const { name, email, password } = validateSignupInput({
    name: adminName,
    email: adminEmail,
    password: adminPassword,
  });

  let connected = false;
  try {
    connected = await connectDB();
    if (!connected) {
      throw new Error('Database connection was not established.');
    }

    await User.init();

    const existingUser = await User.findOne({ email }).select('role email');
    if (existingUser) {
      if (existingUser.role === 'admin') {
        throw new Error('An admin account with this email already exists.');
      }
      throw new Error(
        'A fan account already exists with this email. Refusing to silently promote.'
      );
    }

    const hashedPassword = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
    const adminUser = await User.create({
      name,
      email,
      password: hashedPassword,
      role: 'admin',
    });

    console.log(
      `[Admin Script] Created admin account: id=${adminUser._id.toString()} email=${adminUser.email} role=${adminUser.role}`
    );
  } catch (error) {
    if (error?.code === 11000) {
      throw new Error('An account with this email already exists.');
    }
    throw error;
  } finally {
    await disconnectDB();
  }
};

createAdmin().catch((error) => {
  console.error('[Admin Script] Failed:', error.message);
  process.exit(1);
});
