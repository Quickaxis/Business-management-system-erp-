import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  composeLiveDraft,
  dedupeSegmentAgainstTail,
  formatDictationDuration,
  mergeSpokenText,
  resolveVoiceLocale,
  VOICE_LANGUAGE_OPTIONS,
} from "./voice-input.ts";

describe("Speak to Fill, Android permissions & More menu navigation", () => {
  it("mergeSpokenText preserves existing field text and trims whitespace", () => {
    assert.equal(mergeSpokenText("", "Tea and snacks"), "Tea and snacks");
    assert.equal(
      mergeSpokenText("Office expense", "  for client meeting "),
      "Office expense for client meeting",
    );
    assert.equal(mergeSpokenText("Existing text", "   "), "Existing text");
  });

  it("dedupeSegmentAgainstTail and composeLiveDraft prevent duplicate overlapping speech", () => {
    assert.equal(
      dedupeSegmentAgainstTail("Paid to Rahul", "Paid to Rahul"),
      "",
    );
    assert.equal(
      dedupeSegmentAgainstTail(
        "Paid 500 rupees for site diesel",
        "for site diesel and tea",
      ),
      "and tea",
    );
    assert.equal(
      dedupeSegmentAgainstTail("Meeting with client", "tomorrow at 4 PM"),
      "tomorrow at 4 PM",
    );
    assert.equal(
      composeLiveDraft("First segment", "First segment second part"),
      "First segment second part",
    );
  });

  it("resolves Indian language options (English India, Hindi, Hinglish, Assamese) and formats timer", () => {
    assert.equal(VOICE_LANGUAGE_OPTIONS.length, 4);
    assert.equal(resolveVoiceLocale("en-IN"), "en-IN");
    assert.equal(resolveVoiceLocale("hi-IN"), "hi-IN");
    assert.equal(resolveVoiceLocale("hinglish"), "en-IN");
    assert.equal(resolveVoiceLocale("as-IN"), "as-IN");
    assert.equal(formatDictationDuration(0), "00:00");
    assert.equal(formatDictationDuration(65), "01:05");
  });

  it("declares RECORD_AUDIO and MODIFY_AUDIO_SETTINGS in AndroidManifest and implements continuous SpeechRecognizer", () => {
    const root = process.cwd();
    const manifestSrc = fs.readFileSync(
      path.join(root, "android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    assert.equal(
      manifestSrc.includes("android.permission.RECORD_AUDIO"),
      true,
    );
    assert.equal(
      manifestSrc.includes("android.permission.MODIFY_AUDIO_SETTINGS"),
      true,
    );

    const pluginSrc = fs.readFileSync(
      path.join(
        root,
        "android/app/src/main/java/com/quickaxis/bizflow/NativePermissionsPlugin.java",
      ),
      "utf8",
    );
    assert.equal(pluginSrc.includes("Manifest.permission.RECORD_AUDIO"), true);
    assert.equal(pluginSrc.includes("public void startContinuousSpeech"), true);
    assert.equal(pluginSrc.includes("public void stopContinuousSpeech"), true);
    assert.equal(pluginSrc.includes("public void cancelContinuousSpeech"), true);
    assert.equal(pluginSrc.includes("SpeechRecognizer.createSpeechRecognizer"), true);
    assert.equal(pluginSrc.includes("MAX_CONSECUTIVE_SILENCE_RESTARTS"), false);
    assert.equal(pluginSrc.includes("silence_continue"), true);
    assert.equal(pluginSrc.includes("ERROR_LANGUAGE_NOT_SUPPORTED"), true);

    const permSrc = fs.readFileSync(
      path.join(root, "src/lib/mobile/permissions.ts"),
      "utf8",
    );
    assert.equal(permSrc.includes("export async function ensureMicrophonePermission"), true);
    assert.equal(permSrc.includes("subscribePermissionResumeRefresh"), true);

    const voiceSrc = fs.readFileSync(
      path.join(root, "src/lib/mobile/voice-input.ts"),
      "utf8",
    );
    assert.equal(voiceSrc.includes("ensureMicrophonePermission()"), true);
    assert.equal(voiceSrc.includes("startContinuousSpeech"), true);
    assert.equal(voiceSrc.includes("stopContinuousSpeech"), true);
  });

  it("wires shared SpeakToFillButton and ensureMicrophonePermission across Quick Capture, Money, People, Leads, and Tasks", () => {
    const root = process.cwd();
    for (const relPath of [
      "src/components/quick-capture/quick-capture-dialog.tsx",
      "src/components/people/add-person-modal.tsx",
      "src/components/leads/leads-manager.tsx",
      "src/components/tasks/tasks-manager.tsx",
    ]) {
      const content = fs.readFileSync(path.join(root, relPath), "utf8");
      assert.equal(
        content.includes("useVoiceDictation") || content.includes("SpeakToFillButton"),
        true,
        `${relPath} should use shared voice dictation`,
      );
    }

    const aiLeadSrc = fs.readFileSync(
      path.join(root, "src/components/quick-capture/quick-capture-ai-lead.tsx"),
      "utf8",
    );
    assert.equal(aiLeadSrc.includes("ensureMicrophonePermission()"), true);
    assert.equal(aiLeadSrc.includes("subscribePermissionResumeRefresh"), true);

    const speakBtnSrc = fs.readFileSync(
      path.join(root, "src/components/ui/speak-to-fill-button.tsx"),
      "utf8",
    );
    assert.equal(speakBtnSrc.includes("Start Speaking"), true);
    assert.equal(speakBtnSrc.includes("Stop Listening"), true);
    assert.equal(speakBtnSrc.includes("Processing speech..."), true);
    assert.equal(speakBtnSrc.includes("Start Again"), true);
    assert.equal(speakBtnSrc.includes("Retry"), true);
    assert.equal(speakBtnSrc.includes("VOICE_LANGUAGE_OPTIONS"), true);
    assert.equal(speakBtnSrc.includes("{liveTranscript}"), false);

    const pluginSrc = fs.readFileSync(
      path.join(
        root,
        "android/app/src/main/java/com/quickaxis/bizflow/NativePermissionsPlugin.java",
      ),
      "utf8",
    );
    assert.equal(pluginSrc.includes("suppressEarconBriefly"), true);
    assert.equal(pluginSrc.includes("restoreEarconVolume"), true);

    const qcDialogSrc = fs.readFileSync(
      path.join(root, "src/components/quick-capture/quick-capture-dialog.tsx"),
      "utf8",
    );
    assert.equal(qcDialogSrc.includes("Voice-to-Text Draft"), false);
    assert.equal(qcDialogSrc.includes("<SpeakToFillButton"), true);
  });

  it("preserves hash route in DocumentsManager history.replaceState", () => {
    const docsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/documents/documents-manager.tsx"),
      "utf8",
    );
    assert.equal(
      docsSrc.includes("${url.pathname}${url.search}${url.hash}"),
      true,
    );
  });
});
