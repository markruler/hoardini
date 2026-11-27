/* Registers the message files this bundle shows; imported first by the entry so every module can translate. */
import { registerMessages } from "../shared/i18n/index.js";
import backgroundMessages from "../shared/i18n/messages/background.js";

registerMessages(backgroundMessages);
