#!/usr/bin/env node
import { mappingPointer } from "./codex.mjs";
import { readHookEvent } from "./read-event.mjs";

const text = mappingPointer(await readHookEvent());
if (text) console.log(text);
