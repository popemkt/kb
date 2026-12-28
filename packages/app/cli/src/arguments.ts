/**
 * The CLI's option parsers: each turns one argument into its value or throws
 * the usage error (exit {@link EXIT_USAGE}) commander reports for it.
 */
import { CommanderError } from "commander";
import { EXIT_USAGE } from "./exit.ts";

export const toInt = (v: string): number => Number.parseInt(v, 10);

/** A number of days, as `30d` or `30`. */
export const toDays = (value: string): number => {
  const [, days] = /^(\d+)d?$/.exec(value) ?? [];
  if (days !== undefined) return Number(days);
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `--older-than is a number of days, as 30d, not ${value}`,
  );
};

/** How the process is governed (`--governance`): `required` or `off`. */
export const toGovernance = (value: string): "required" | "off" => {
  if (value === "required" || value === "off") return value;
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `--governance is required or off, not ${value}`,
  );
};
