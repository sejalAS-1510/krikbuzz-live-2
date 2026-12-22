import SimulatorLease from '../models/SimulatorLease.js';

export const DEFAULT_LEASE_DURATION_MS = 10000;

const isDuplicateKeyError = (error) =>
  error?.code === 11000 || error?.cause?.code === 11000;

/**
 * Atomically acquires or renews a MongoDB-backed simulator ownership lease.
 * Uses explicit expiresAt comparisons (never a TTL index) so expiry is strictly
 * deterministic and stale owners cannot continue writing after losing ownership.
 */
export const acquireOrRenewLease = async ({
  leaseKey,
  ownerId,
  durationMs = DEFAULT_LEASE_DURATION_MS,
  now = new Date(),
}) => {
  const expiresAt = new Date(now.getTime() + durationMs);

  // 1. Renew if this process already owns the lease (even if slightly past expiry and unclaimed)
  const renewed = await SimulatorLease.findOneAndUpdate(
    { leaseKey, ownerId },
    { $set: { expiresAt, updatedAt: now } },
    { returnDocument: 'after', runValidators: true }
  ).lean();

  if (renewed) {
    return { acquired: true, lease: renewed };
  }

  // 2. Attempt atomic takeover of an expired lease (increments monotonic fencingToken)
  const takenOver = await SimulatorLease.findOneAndUpdate(
    { leaseKey, expiresAt: { $lte: now } },
    {
      $set: { ownerId, expiresAt, updatedAt: now },
      $inc: { fencingToken: 1 },
    },
    { returnDocument: 'after', runValidators: true }
  ).lean();

  if (takenOver) {
    return { acquired: true, lease: takenOver };
  }

  // 3. Attempt first-time lease creation
  try {
    const created = await SimulatorLease.create({
      leaseKey,
      ownerId,
      fencingToken: 1,
      expiresAt,
      updatedAt: now,
    });
    return { acquired: true, lease: created.toObject() };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return { acquired: false, lease: null };
    }
    throw error;
  }
};

/**
 * Safely releases the lease only if this owner still holds it.
 */
export const releaseLease = async ({ leaseKey, ownerId }) => {
  const result = await SimulatorLease.deleteOne({ leaseKey, ownerId });
  return result.deletedCount === 1;
};

/**
 * Verifies ownership inside an active MongoDB transaction session so a stale
 * simulator owner can never commit a delivery after losing its lease.
 */
export const assertLeaseHeldInSession = async (lease, session, now = new Date()) => {
  if (!lease) {
    return true;
  }

  const active = await SimulatorLease.findOne({
    leaseKey: lease.leaseKey,
    ownerId: lease.ownerId,
    fencingToken: lease.fencingToken,
    expiresAt: { $gt: now },
  })
    .session(session)
    .lean();

  return Boolean(active);
};
