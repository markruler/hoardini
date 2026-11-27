/* Registers the message files this bundle shows; imported first by the entry so every module can translate. */
import { registerMessages } from "../shared/i18n/index.js";
import reelMessages from "../shared/i18n/messages/reel.js";

registerMessages(reelMessages);
