// SQLite's trim needs the characters JavaScript's String.prototype.trim removes spelled out.
export const JAVASCRIPT_TRIM_WHITESPACE = " \t\n\r\v\f                 　﻿";

const text = `json_extract(payload_json, '$.text')`;
const whitespace = `'${JAVASCRIPT_TRIM_WHITESPACE}'`;

/**
 * A user message that is a `/compact` command, whose turn defers context to the next one. The
 * partial index on it is only used when the read spells this text the same way.
 */
export const DEFERRED_COMMAND_MESSAGE_CONDITION = `role = 'user' AND lower(trim(${text}, ${whitespace})) = '/compact'`;
