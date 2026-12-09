#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { mappingPointer } from "./codex.mjs";

const text = mappingPointer(JSON.parse(readFileSync(0, "utf8") || "{}"));
if (text) console.log(text);
