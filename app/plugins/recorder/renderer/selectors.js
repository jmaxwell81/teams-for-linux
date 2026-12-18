"use strict";

/**
 * Every Teams DOM selector the recorder's renderer tools (captionRecorder.js, chatArchiver.js) rely on, in one
 * place. Teams changes its markup without notice; when a Teams update breaks capture, this is the file to fix, and
 * scripts/probe-recorder-selectors.js reads it to show which selectors still match in a running Teams II.
 *
 * Pure data, no DOM access: the renderer tools, the probe script and the unit tests all require it.
 * tests/unit/recorderSelectors.test.js fails when a renderer tool carries an inline selector instead of one from here.
 *
 * `when` says where a selector can match, so a miss is read correctly: "call" only while a call is on screen,
 * "captions" only with Live Captions on, "chat" with a chat open (the meeting chat pane for "meetingChat"),
 * "menu" only after the call's More menu is opened (the auto-enable of Live Captions; UNVERIFIED against a live client).
 */

const GROUPS = {
	captionRoot: {
		when: "captions",
		selectors: [
			'[data-tid="closed-caption-v2-virtual-list-content"]',
			'[data-tid="closed-caption-renderer-wrapper"]',
			'[aria-label="Live Captions"]',
		],
	},
	captionText: { when: "captions", selectors: ['[data-tid="closed-caption-text"]'] },
	captionAuthor: { when: "captions", selectors: ['[data-tid="author"]'] },
	captionBody: { when: "captions", selectors: [".fui-ChatMessageCompact__body"] },
	meetingTitle: {
		when: "call",
		selectors: [
			'[data-tid="call-title"]',
			'[data-tid="calling-meeting-title"]',
			'[data-tid="meeting-title"]',
			'[data-tid="title-bar-title"]',
		],
	},
	stage: {
		when: "call",
		selectors: [
			'[data-tid="MixedStage-wrapper"]', // VERIFIED in a live call: holds the participant tiles of the gallery
			'[data-tid="calling-stage"]',
			'[data-tid="calling-stage-layout"]',
			'[data-tid="stage"]',
			'[data-tid="screen-share-stage"]',
			'[data-tid="shared-content"]',
			'[data-tid="maingrid-video-container"]',
			'[data-tid="main-stage-content"]',
		],
	},
	// Stage view (renderer/stageView.js): is the stage the people grid or shared content? Every group below is UNVERIFIED
	// against a live call (guesses at Teams' markup); run `node scripts/probe-recorder-selectors.js --stage` during a call
	// and fix them HERE. A wrong guess only makes the answer "unknown", which is still captured.
	// UNVERIFIED: elements that exist only while content is shared. Counted only when they cover a sizeable part of the stage.
	shareContent: {
		when: "call",
		selectors: [
			'[data-tid*="screen-share"]',
			'[data-tid*="shared-content"]',
			'[data-tid*="content-share"]',
			'[data-tid*="presenting"]',
			'[aria-label*="screen" i][aria-label*="shar" i]',
			'[aria-label*="presenting" i]',
		],
	},
	// UNVERIFIED: the toolbar's Stop sharing / Stop presenting button. Visible at any size means content is shared.
	shareControl: {
		when: "call",
		selectors: ['[aria-label*="stop sharing" i]', '[aria-label*="stop presenting" i]', '[data-tid*="stop-sharing"]', '[data-tid*="stop-presenting"]'],
	},
	// UNVERIFIED: one participant tile (name tag, tile container). <video> elements are counted as tiles too.
	stageTiles: {
		when: "call",
		// VERIFIED in a live call: [data-cid="calling-participant-stream"] is one participant's tile (camera or avatar), [data-tid="participant-avatar"] the avatar of a tile without camera.
		selectors: ['[data-cid="calling-participant-stream"]', '[data-tid="participant-avatar"]', '[data-tid="participant-info-nametag"]', '[data-tid*="video-tile" i]', '[data-tid*="participant-tile" i]'],
	},
	// UNVERIFIED: the name tag under or over a participant (also on avatar tiles of people with the camera off).
	stageNameTag: {
		when: "call",
		selectors: ['[data-tid="participant-info-nametag"]', '[data-tid*="nametag" i]', '[data-tid*="name-tag" i]'], // the first one is VERIFIED in a live call
	},
	// Media elements whose size shows what the stage is mostly made of.
	stageMedia: { when: "call", selectors: ["video", "canvas"] },
	// Only the probe lists these: every data-tid inside the stage (names, never values of other attributes).
	stageTid: { when: "call", selectors: ["[data-tid]"] },
	// Call-only UI. NOT a plain text chat, which a fuzzy "Leave" match would hit.
	meeting: {
		when: "call",
		selectors: [
			"#hangup-button",
			'[data-tid="hangup-button"]',
			'[data-tid="call-hangup"]',
			'[data-tid="call-duration"]',
			'[data-tid="call-duration-custom"]',
			'[data-tid="modern-stage-wrapper"]',
			'[data-tid="calling-stage"]',
			'[data-tid="ubar-toolbar-wrapper"]',
		],
	},
	// A second, independent signal that people are in the call.
	roster: {
		when: "call",
		selectors: [
			'[data-tid="participant-info-nametag"]',
			'[data-tid="roster-button-tile"]',
			'[data-tid="roster-button"]',
			'[data-tid="call-recording-indicator"]',
			'[data-tid="closed-caption-v2-virtual-list-content"]',
		],
	},
	// Auto-enable of Live Captions (best effort, UNVERIFIED): the call's More button, then the captions menu item.
	captionMore: {
		when: "call",
		selectors: ['[data-tid="callingButtons-showMoreBtn"]', "#callingButtons-showMoreBtn", '[data-tid="more-button"]'],
	},
	captionToggle: {
		when: "menu",
		selectors: ['[data-tid="closed-captions-button"]', "#closed-captions-button", '[data-tid="toggle-captions-button"]'],
	},
	captionLanguageMenu: {
		when: "menu",
		selectors: ['[data-tid="LanguageSpeechMenuControl-id"]', "#LanguageSpeechMenuControl-id"],
	},
	chatMessage: { when: "chat", selectors: ['[data-tid="chat-pane-message"], [id^="message-body-"]'] },
	chatAuthor: { when: "chat", selectors: ['[data-tid="message-author-name"]', "[data-person-mri][aria-label]"] },
	chatContent: { when: "chat", selectors: ['[id^="content-"]', "[data-message-content]"] },
	chatControlMessage: { when: "chat", selectors: ['[data-tid="control-message-renderer"]'] },
	chatItem: { when: "chat", selectors: ['[data-tid="chat-pane-item"]', ".fui-ChatMessage"] },
	chatTime: { when: "chat", selectors: ["time[datetime]"] },
	chatEdited: { when: "chat", selectors: ['[data-tid="message-edited"], [data-tid*="edited" i], [aria-label="Edited"]'] },
	chatDeleted: { when: "chat", selectors: ['[data-tid*="deleted" i], [data-tid="message-deleted"]'] },
	chatReply: {
		when: "chat",
		selectors: ['[data-tid*="quoted-reply" i], [data-tid*="reply-preview" i], [data-tid*="reply-card" i], blockquote'],
	},
	chatReaction: { when: "chat", selectors: ['[data-tid*="reaction" i][aria-label]'] },
	chatAttachment: {
		when: "chat",
		selectors: ['[data-tid*="attachment" i], [data-tid*="file-card" i], [data-tid*="file-name" i]'],
	},
	chatNotesTab: { when: "chat", selectors: ['[data-tid="tab-item-com.microsoft.chattabs.chatnotes"]'] },
	chatTabItem: { when: "chat", selectors: ['[data-tid^="tab-item-com.microsoft.chattabs."]'] },
	notesCanvas: {
		when: "chat",
		selectors: ['[role="textbox"][aria-label="Canvas"]', '[role="textbox"].scriptor-pageContainer'],
	},
	// The message compose box of the open chat (never the Notes canvas): "Insert in open chat" of the follow-up draft types into it, never sends.
	composeBox: {
		when: "chat",
		selectors: ['[data-tid="ckeditor"][contenteditable="true"]', 'div[role="textbox"][contenteditable="true"][aria-label*="message" i]'],
	},
	chatPane: {
		when: "chat",
		selectors: [
			'[data-tid="message-pane-list-viewport"]',
			'[data-tid="message-pane-list-runway"]',
			'[data-tid="message-pane-body"]',
			'[data-tid="message-pane-layout"]',
			'[data-tid="chat-pane-list"]',
			'[role="log"]',
		],
	},
	chatTitle: {
		when: "chat",
		selectors: [
			'[data-tid="chat-title"]',
			'[data-tid="chat-header-title"]',
			'[data-tid="chatHeaderTitle"]',
			'[data-tid="thread-header-title"]',
			'[data-tid="right-side-panel-header-title"]',
			'[data-tid="chat-header"] h1',
			'[data-tid="chat-header"] h2',
		],
	},
	chatListItem: { when: "chat", selectors: ['[id^="title-chat-list-item_"]'] },
	// UNVERIFIED GUESSES (no live call was available): elements inside the call surface that may carry the meeting chat's
	// thread id in an attribute (data-convid, data-thread-id, a data-tid / id / href holding 19:meeting_...). Only values that
	// match a 19:meeting_ thread id are used, so a wrong guess finds nothing instead of the wrong thing.
	callThreadHint: {
		when: "call",
		selectors: ["[data-convid]", "[data-thread-id]", "[data-threadid]", '[data-tid*="19:meeting_"]', '[id*="19:meeting_"]', 'a[href*="19:meeting_"]', 'a[href*="19%3Ameeting_"]'],
	},
	// UNVERIFIED: the chat list entries of meeting chats (element id title-chat-list-item_19:meeting_...), matched to the call by name.
	meetingChatListItem: { when: "chat", selectors: ['[id^="title-chat-list-item_19:meeting_"]', '[id^="title-chat-list-item_19%3Ameeting_"]'] },
};

/** The chat list entry of one conversation (its element id is title-chat-list-item_<thread id>). */
const CHAT_LIST_ITEM_ID_PREFIX = "title-chat-list-item_";
function chatListItemById(threadId) {
	return `[id="${CHAT_LIST_ITEM_ID_PREFIX}${String(threadId).replaceAll('"', "")}"]`;
}

/** The first (primary) selector of a group, for code that needs exactly one. */
const one = (name) => GROUPS[name].selectors[0];
const list = (name) => GROUPS[name].selectors;

/** Flat list of { group, when, selector } for the probe script and the tests. */
function allSelectors() {
	return Object.entries(GROUPS).flatMap(([group, { when, selectors }]) => selectors.map((selector) => ({ group, when, selector })));
}

module.exports = { GROUPS, one, list, allSelectors, chatListItemById, CHAT_LIST_ITEM_ID_PREFIX };
