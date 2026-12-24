// Imported by a test that draws the deck, so what the person saved on this computer (tab order, theme) cannot change it.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-deck-home-'));
