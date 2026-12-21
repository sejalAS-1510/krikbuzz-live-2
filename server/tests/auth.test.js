import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import { authenticate, requireRole } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const testAdminApp = express();
testAdminApp.use(express.json());
testAdminApp.get('/test-admin', authenticate, requireRole('admin'), (req, res) => {
  res.status(200).json({ ok: true, role: req.user.role });
});
testAdminApp.use(errorHandler);

const validFan = {
  name: 'Test Fan',
  email: 'fan@example.com',
  password: 'Example123!',
};

let mongoServer;
let originalJwtSecret;
let originalJwtExpiresIn;
let testJwtSecret;

const expectNoPasswordLeak = (body) => {
  const serialized = JSON.stringify(body);
  expect(body).not.toHaveProperty('password');
  expect(body.user).not.toHaveProperty('password');
  expect(serialized).not.toContain('$2b$');
  expect(serialized).not.toContain('$2a$');
  expect(serialized).not.toContain(validFan.password);
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  originalJwtExpiresIn = process.env.JWT_EXPIRES_IN;
  testJwtSecret = crypto.randomBytes(32).toString('hex');
  process.env.JWT_SECRET = testJwtSecret;
  process.env.JWT_EXPIRES_IN = '1h';

  mongoServer = await MongoMemoryServer.create({
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(mongoServer.getUri(), { dbName: 'krikbuzz_live_test' });
  await User.syncIndexes();
});

beforeEach(async () => {
  await User.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }

  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }

  if (originalJwtExpiresIn === undefined) {
    delete process.env.JWT_EXPIRES_IN;
  } else {
    process.env.JWT_EXPIRES_IN = originalJwtExpiresIn;
  }
});

describe('Authentication API', () => {
  it('signs up a new fan, hashes password, and logs in successfully', async () => {
    const signupRes = await request(app).post('/api/auth/signup').send(validFan);

    expect(signupRes.status).toBe(201);
    expect(typeof signupRes.body.token).toBe('string');
    expect(signupRes.body.user).toMatchObject({
      name: 'Test Fan',
      email: 'fan@example.com',
      role: 'fan',
    });
    expect(signupRes.body.user.id).toBeTruthy();
    expectNoPasswordLeak(signupRes.body);

    const defaultQueryUser = await User.findById(signupRes.body.user.id);
    expect(defaultQueryUser.password).toBeUndefined();

    const storedUser = await User.findById(signupRes.body.user.id).select('+password');
    expect(storedUser.password).not.toBe(validFan.password);
    expect(storedUser.password).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare(validFan.password, storedUser.password)).toBe(true);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'FAN@EXAMPLE.COM',
      password: validFan.password,
    });

    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');
    expect(loginRes.body.user).toEqual(signupRes.body.user);
    expectNoPasswordLeak(loginRes.body);
  });

  it('rejects duplicate email and case-insensitive duplicate email with 409', async () => {
    const first = await request(app).post('/api/auth/signup').send(validFan);
    expect(first.status).toBe(201);

    const duplicate = await request(app).post('/api/auth/signup').send(validFan);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toHaveProperty('error');

    const caseInsensitive = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, email: 'FAN@Example.COM' });
    expect(caseInsensitive.status).toBe(409);
    expect(caseInsensitive.body).toHaveProperty('error');
  });

  it('handles concurrent duplicate signup requests safely with unique index', async () => {
    const [resA, resB] = await Promise.all([
      request(app).post('/api/auth/signup').send(validFan),
      request(app).post('/api/auth/signup').send({ ...validFan, email: 'Fan@Example.com' }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const count = await User.countDocuments({ email: 'fan@example.com' });
    expect(count).toBe(1);
  });

  it('validates email, required fields, and password length constraints', async () => {
    const invalidEmail = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, email: 'not-an-email' });
    expect(invalidEmail.status).toBe(400);

    const missingFields = await request(app)
      .post('/api/auth/signup')
      .send({ email: validFan.email });
    expect(missingFields.status).toBe(400);

    const shortName = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, name: 'A' });
    expect(shortName.status).toBe(400);

    const shortPassword = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, password: 'short' });
    expect(shortPassword.status).toBe(400);

    const over72BytesAscii = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, password: 'a'.repeat(73) });
    expect(over72BytesAscii.status).toBe(400);

    // 25 3-byte UTF-8 characters = 75 bytes (> 72-byte bcrypt limit)
    const over72BytesUtf8 = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, password: '₹'.repeat(25) });
    expect(over72BytesUtf8.status).toBe(400);
  });

  it('returns the same generic 401 error for incorrect password and nonexistent user', async () => {
    await request(app).post('/api/auth/signup').send(validFan);

    const wrongPasswordRes = await request(app).post('/api/auth/login').send({
      email: validFan.email,
      password: 'WrongPassword123!',
    });

    const missingUserRes = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: validFan.password,
    });

    expect(wrongPasswordRes.status).toBe(401);
    expect(missingUserRes.status).toBe(401);
    expect(wrongPasswordRes.body.error).toBe(missingUserRes.body.error);
  });

  it('ignores client-supplied admin role during public signup', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ ...validFan, role: 'admin' });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('fan');

    const storedUser = await User.findById(res.body.user.id);
    expect(storedUser.role).toBe('fan');
  });

  it('returns safe profile for GET /api/auth/me with valid bearer token', async () => {
    const signupRes = await request(app).post('/api/auth/signup').send(validFan);
    const { token, user } = signupRes.body;

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body).toEqual({ user });
    expectNoPasswordLeak(meRes.body);
  });

  it('rejects missing, invalid, wrong-algorithm, expired, and deleted-user tokens', async () => {
    const missingRes = await request(app).get('/api/auth/me');
    expect(missingRes.status).toBe(401);

    const malformedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-jwt');
    expect(malformedRes.status).toBe(401);

    const signupRes = await request(app).post('/api/auth/signup').send(validFan);
    const userId = signupRes.body.user.id;

    const wrongSecretToken = jwt.sign(
      { sub: userId, role: 'fan' },
      crypto.randomBytes(32).toString('hex'),
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const wrongSecretRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${wrongSecretToken}`);
    expect(wrongSecretRes.status).toBe(401);

    const wrongAlgToken = jwt.sign({ sub: userId, role: 'fan' }, testJwtSecret, {
      algorithm: 'HS512',
      expiresIn: '1h',
    });
    const wrongAlgRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${wrongAlgToken}`);
    expect(wrongAlgRes.status).toBe(401);

    const expiredToken = jwt.sign({ sub: userId, role: 'fan' }, testJwtSecret, {
      algorithm: 'HS256',
      expiresIn: -10,
    });
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    await User.findByIdAndDelete(userId);
    const deletedUserRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${signupRes.body.token}`);
    expect(deletedUserRes.status).toBe(401);
  });
});

describe('Role-based authorization middleware', () => {
  it('denies fan users access to admin-only routes with 403', async () => {
    const signupRes = await request(app).post('/api/auth/signup').send(validFan);

    const res = await request(testAdminApp)
      .get('/test-admin')
      .set('Authorization', `Bearer ${signupRes.body.token}`);

    expect(res.status).toBe(403);
    expect(res.body).toHaveProperty('error');
  });

  it('grants admin users access to admin-only routes with 200', async () => {
    const hashedPassword = await bcrypt.hash('AdminPass123!', 12);
    const adminUser = await User.create({
      name: 'Admin User',
      email: 'admin@example.com',
      password: hashedPassword,
      role: 'admin',
    });

    const adminToken = jwt.sign(
      { sub: adminUser._id.toString(), role: 'admin' },
      testJwtSecret,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const res = await request(testAdminApp)
      .get('/test-admin')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, role: 'admin' });
  });

  it('rejects unauthenticated requests to admin-only routes with 401', async () => {
    const res = await request(testAdminApp).get('/test-admin');
    expect(res.status).toBe(401);
  });
});
