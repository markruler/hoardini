/* Registers the message files this bundle shows; imported first by the entry so every module can translate. */
import { registerMessages } from '../shared/i18n/index.js';
import panelMessages from '../shared/i18n/messages/panel.js';
import galleryMessages from '../shared/i18n/messages/gallery.js';
import captureMessages from '../shared/i18n/messages/capture.js';
import contentMessages from '../shared/i18n/messages/content.js';

registerMessages(panelMessages, galleryMessages, captureMessages, contentMessages);
