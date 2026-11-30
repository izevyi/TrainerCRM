import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createPasswordBlocklist,
  isBlockedTrainerPassword,
  PasswordBlocklistError,
} from "./password-blocklist";

describe("trainer password blocklist", () => {
  it.each([
    "12345678",
    "password",
    "qwerty123",
    "PASSWORD",
    "Password",
    "QWERTY123",
  ])("rejects a known weak password: %s", (password) => {
    expect(isBlockedTrainerPassword(password)).toBe(true);
  });

  it.each([
    "пароль123",
    "ПАРОЛЬ123",
    "йцукенгш",
    "тренер123",
    "TrainerCRM",
    "TrainerCRM123",
  ])("rejects a local weak password: %s", (password) => {
    expect(isBlockedTrainerPassword(password)).toBe(true);
  });

  it.each([
    "aaaaaaaa",
    "11111111",
    "яяяяяяяя",
    "!!!!!!!!",
    "🙂🙂🙂🙂🙂🙂🙂🙂",
  ])("rejects repeated characters: %s", (password) => {
    expect(isBlockedTrainerPassword(password)).toBe(true);
  });

  it.each([
    "winter-lantern-copper-7391",
    "Синий маяк над тихим озером 7319",
    "Forest!Cloud#River_839271",
  ])("accepts an unlisted password: %s", (password) => {
    expect(isBlockedTrainerPassword(password)).toBe(false);
  });

  it("does not reject merely containing a weak word", () => {
    expect(isBlockedTrainerPassword(
      "winter-password-lantern-7391",
    )).toBe(false);
  });

  it("rejects an empty dictionary", () => {
    expect(() => createPasswordBlocklist(
      Buffer.alloc(0),
    )).toThrow(PasswordBlocklistError);
  });

  it("rejects a corrupted dictionary", () => {
    const binary = readFileSync(join(
      process.cwd(),
      "data/password-blocklist/ncsc-sha256.bin",
    ));

    binary[0] ^= 1;

    expect(() => createPasswordBlocklist(
      binary,
    )).toThrow(PasswordBlocklistError);
  });

  it("rejects a truncated dictionary", () => {
    const binary = readFileSync(join(
      process.cwd(),
      "data/password-blocklist/ncsc-sha256.bin",
    ));

    expect(() => createPasswordBlocklist(
      binary.subarray(0, binary.length - 32),
    )).toThrow(PasswordBlocklistError);
  });
});
