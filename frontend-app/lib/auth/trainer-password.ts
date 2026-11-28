import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const TRAINER_PASSWORD_MAX_BYTES = 1024;
export const TRAINER_PASSWORD_SALT_BYTES = 16;
export const TRAINER_PASSWORD_DERIVED_KEY_BYTES = 32;

const SCRYPT_VERSION = 1;
const SCRYPT_COST = 16_384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;
const SCRYPT_LEGACY_MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const SCRYPT_STRONG_COST = 131_072;
const SCRYPT_STRONG_MAX_MEMORY_BYTES = 160 * 1024 * 1024;

export const TRAINER_PASSWORD_MAX_CONCURRENT = 2;

// Shared by login and registration within the same Node.js process.
const runtime = globalThis as typeof globalThis & {
  __trainercrmPasswordWork?: { active: number };
};

const passwordWork = (
  runtime.__trainercrmPasswordWork ??= { active: 0 }
);
const HASH_PATTERN =
  /^\$scrypt\$v=([1-9][0-9]*)\$N=([1-9][0-9]*),r=([1-9][0-9]*),p=([1-9][0-9]*)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

export class TrainerPasswordError extends Error {
  constructor(message: "PASSWORD_INVALID") {
    super(message);
    this.name = "TrainerPasswordError";
  }
}

type ParsedPasswordHash = {
  cost: number;
  blockSize: number;
  parallelization: number;
  salt: Buffer;
  derivedKey: Buffer;
};

function isValidPassword(password: string): boolean {
  const length = Buffer.byteLength(password, "utf8");
  return length > 0 && length <= TRAINER_PASSWORD_MAX_BYTES;
}

function decodeCanonicalBase64url(value: string): Buffer | undefined {
  const decoded = Buffer.from(value, "base64url");
  return decoded.toString("base64url") === value ? decoded : undefined;
}

function parsePasswordHash(encodedHash: string): ParsedPasswordHash | undefined {
  if (Buffer.byteLength(encodedHash, "utf8") > 1024) return undefined;

  const match = HASH_PATTERN.exec(encodedHash);
  if (!match) return undefined;

  const version = Number(match[1]);
  const cost = Number(match[2]);
  const blockSize = Number(match[3]);
  const parallelization = Number(match[4]);
  if (
    version !== SCRYPT_VERSION ||
    (cost !== SCRYPT_COST && cost !== SCRYPT_STRONG_COST) ||
    blockSize !== SCRYPT_BLOCK_SIZE ||
    parallelization !== SCRYPT_PARALLELIZATION
  ) {
    return undefined;
  }

  const salt = decodeCanonicalBase64url(match[5]);
  const derivedKey = decodeCanonicalBase64url(match[6]);
  if (
    !salt ||
    salt.length < TRAINER_PASSWORD_SALT_BYTES ||
    salt.length > 32 ||
    !derivedKey ||
    derivedKey.length !== TRAINER_PASSWORD_DERIVED_KEY_BYTES
  ) {
    return undefined;
  }

  return { cost, blockSize, parallelization, salt, derivedKey };
}

async function derivePasswordKey(
  password: string,
  parameters: Omit<ParsedPasswordHash, "derivedKey">,
): Promise<Buffer> {
  if (passwordWork.active >= TRAINER_PASSWORD_MAX_CONCURRENT) {
    throw new Error("PASSWORD_WORK_BUSY");
  }

  passwordWork.active++;

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(
        password,
        parameters.salt,
        TRAINER_PASSWORD_DERIVED_KEY_BYTES,
        {
          N: parameters.cost,
          r: parameters.blockSize,
          p: parameters.parallelization,
          maxmem: parameters.cost === SCRYPT_STRONG_COST
            ? SCRYPT_STRONG_MAX_MEMORY_BYTES
            : SCRYPT_LEGACY_MAX_MEMORY_BYTES,
        },
        (error, derivedKey) => {
          if (error) reject(new Error("PASSWORD_WORK_UNAVAILABLE"));
          else resolve(derivedKey);
        },
      );
    });
  } finally {
    passwordWork.active--;
  }
}

export function strongTrainerPasswordHashesEnabled(): boolean {
  return process.env.TRAINERCRM_STRONG_PASSWORD_HASHES === "1";
}

export function needsTrainerPasswordRehash(encodedHash: string): boolean {
  return parsePasswordHash(encodedHash)?.cost === SCRYPT_COST;
}

export async function hashTrainerPassword(
  password: string,
  profile: "legacy" | "strong" = "legacy",
): Promise<string> {
  if (!isValidPassword(password)) {
    throw new TrainerPasswordError("PASSWORD_INVALID");
  }

  const cost = profile === "strong"
    ? SCRYPT_STRONG_COST
    : SCRYPT_COST;

  const salt = randomBytes(TRAINER_PASSWORD_SALT_BYTES);
  const derivedKey = await derivePasswordKey(password, {
    cost,
    blockSize: SCRYPT_BLOCK_SIZE,
    parallelization: SCRYPT_PARALLELIZATION,
    salt,
  });

  return `$scrypt$v=${SCRYPT_VERSION}$N=${cost},r=${SCRYPT_BLOCK_SIZE},p=${SCRYPT_PARALLELIZATION}$${salt.toString("base64url")}$${derivedKey.toString("base64url")}`;
}

export async function verifyTrainerPassword(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  if (!isValidPassword(password)) return false;

  const parsed = parsePasswordHash(encodedHash);
  if (!parsed) return false;

  const candidate = await derivePasswordKey(password, parsed);
  return timingSafeEqual(parsed.derivedKey, candidate);
}

// During migration, perform both supported scrypt costs
// regardless of whether the account exists.
export async function verifyTrainerLoginPassword(
  password: string,
  encodedHash?: string,
): Promise<boolean> {
  if (!isValidPassword(password)) return false;

  const parsed = encodedHash
    ? parsePasswordHash(encodedHash)
    : undefined;

  let verified = false;

  for (const cost of [SCRYPT_COST, SCRYPT_STRONG_COST]) {
    if (parsed && parsed.cost === cost) {
      const candidate = await derivePasswordKey(password, parsed);
      verified = timingSafeEqual(parsed.derivedKey, candidate);
    } else {
      // Dummy work is never accepted as authentication.
      await derivePasswordKey(password, {
        cost,
        blockSize: SCRYPT_BLOCK_SIZE,
        parallelization: SCRYPT_PARALLELIZATION,
        salt: Buffer.alloc(TRAINER_PASSWORD_SALT_BYTES),
      });
    }
  }

  return verified;
}
