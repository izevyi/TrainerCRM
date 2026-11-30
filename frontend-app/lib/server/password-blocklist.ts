import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import manifest from "../../data/password-blocklist/manifest.json";

const RECORD_BYTES = 32;

const localBlockedPasswords = new Set([
  "парольпароль",
  "пароль123",
  "пароль1234",
  "пароль12345",
  "йцукен123",
  "йцукенгш",
  "йцукенгшщз",
  "тренер123",
  "фитнес123",
  "trainercrm",
  "trainercrm123",
  "trainercrm2026",
  "qwertyйцукен",
]);

export class PasswordBlocklistError extends Error {
  constructor() {
    super("PASSWORD_BLOCKLIST_UNAVAILABLE");
    this.name = "PasswordBlocklistError";
  }
}

function sha256(value: string | Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}

export function createPasswordBlocklist(
  source: Buffer,
): (password: string) => boolean {
  const binary = Buffer.from(source);

  if (
    manifest.formatVersion !== 1 ||
    manifest.algorithm !== "SHA-256" ||
    manifest.recordBytes !== RECORD_BYTES ||
    manifest.encoding !== "UTF-8" ||
    manifest.matching !== "exact" ||
    manifest.sorted !== true ||
    binary.length !== manifest.binaryBytes ||
    binary.length !== manifest.entryCount * RECORD_BYTES ||
    sha256(binary).toString("hex") !== manifest.binarySha256
  ) {
    throw new PasswordBlocklistError();
  }

  for (
    let offset = RECORD_BYTES;
    offset < binary.length;
    offset += RECORD_BYTES
  ) {
    const previous = binary.subarray(
      offset - RECORD_BYTES, offset,
    );

    const current = binary.subarray(
      offset, offset + RECORD_BYTES,
    );

    if (Buffer.compare(previous, current) >= 0) {
      throw new PasswordBlocklistError();
    }
  }

  return function contains(password: string): boolean {
    const digest = sha256(password);

    let low = 0;
    let high = manifest.entryCount - 1;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const offset = middle * RECORD_BYTES;

      const comparison = Buffer.compare(
        digest,
        binary.subarray(offset, offset + RECORD_BYTES),
      );

      if (comparison === 0) return true;

      if (comparison < 0) high = middle - 1;
      else low = middle + 1;
    }

    return false;
  };
}

let cachedBlocklist:
  | ((password: string) => boolean)
  | undefined;

function getBlocklist() {
  if (!cachedBlocklist) {
    try {
      const binary = readFileSync(join(
        process.cwd(),
        "data",
        "password-blocklist",
        "ncsc-sha256.bin",
      ));

      cachedBlocklist = createPasswordBlocklist(binary);
    } catch {
      throw new PasswordBlocklistError();
    }
  }

  return cachedBlocklist;
}

function isRepeatedCharacterPassword(
  password: string,
): boolean {
  const characters = Array.from(password);

  return characters.length > 1 &&
    characters.every(
      (character) => character === characters[0],
    );
}

export function isBlockedTrainerPassword(
  password: string,
): boolean {
  const contains = getBlocklist();
  const lowercase = password.toLowerCase();

  return (
    localBlockedPasswords.has(lowercase) ||
    isRepeatedCharacterPassword(password) ||
    contains(password) ||
    (lowercase !== password && contains(lowercase))
  );
}
