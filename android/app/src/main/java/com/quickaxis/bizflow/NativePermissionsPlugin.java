package com.quickaxis.bizflow;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "NativePermissions",
    permissions = {
        @Permission(strings = { Manifest.permission.CAMERA }, alias = "camera"),
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { Manifest.permission.READ_CONTACTS }, alias = "contacts"),
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications")
    }
)
public class NativePermissionsPlugin extends Plugin {
    private static final String PREFS_NAME = "bizflow_perm_prefs";
    private static final int MAX_BUSY_RETRIES = 3;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService contactsExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean contactPickerInFlight = new AtomicBoolean(false);
    private SpeechRecognizer speechRecognizer = null;
    private boolean continuousSessionActive = false;
    private boolean manualStopRequested = false;
    private boolean ignoringNextClientError = false;
    private String activeLanguage = "en-IN";
    private int busyRetryCount = 0;
    private boolean notificationMutedByUs = false;

    private void suppressEarconBriefly() {
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (am == null || notificationMutedByUs) return;
            am.adjustStreamVolume(AudioManager.STREAM_NOTIFICATION, AudioManager.ADJUST_MUTE, 0);
            notificationMutedByUs = true;
            mainHandler.postDelayed(this::restoreEarconVolume, 650L);
        } catch (RuntimeException ignored) {
            notificationMutedByUs = false;
        }
    }

    private void restoreEarconVolume() {
        if (!notificationMutedByUs) return;
        notificationMutedByUs = false;
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                am.adjustStreamVolume(AudioManager.STREAM_NOTIFICATION, AudioManager.ADJUST_UNMUTE, 0);
            }
        } catch (RuntimeException ignored) {
            // Ignore devices that restrict notification stream adjustments
        }
    }

    private String manifestPermissionForAlias(String alias) {
        if ("microphone".equals(alias)) return Manifest.permission.RECORD_AUDIO;
        if ("contacts".equals(alias)) return Manifest.permission.READ_CONTACTS;
        if ("notifications".equals(alias)) return "android.permission.POST_NOTIFICATIONS";
        return Manifest.permission.CAMERA;
    }

    private String resolveStatus(String alias, String manifestPermission) {
        if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return "granted";
        }
        Context ctx = getContext();
        if (ContextCompat.checkSelfPermission(ctx, manifestPermission) == PackageManager.PERMISSION_GRANTED) {
            return "granted";
        }
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean askedBefore = prefs.getBoolean("asked_" + alias, false);
        boolean showRationale = getActivity() != null &&
            ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), manifestPermission);

        if (askedBefore && !showRationale) {
            return "permanently_denied";
        }
        return askedBefore ? "denied" : "prompt";
    }

    @PluginMethod
    public void getPermissionStatuses(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("camera", resolveStatus("camera", Manifest.permission.CAMERA));
        ret.put("microphone", resolveStatus("microphone", Manifest.permission.RECORD_AUDIO));
        ret.put("contacts", resolveStatus("contacts", Manifest.permission.READ_CONTACTS));
        ret.put("notifications", resolveStatus("notifications", "android.permission.POST_NOTIFICATIONS"));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestFeaturePermission(PluginCall call) {
        String alias = call.getString("permission", "");
        if (!"camera".equals(alias) && !"microphone".equals(alias) && !"contacts".equals(alias) && !"notifications".equals(alias)) {
            call.reject("Unsupported permission alias: " + alias);
            return;
        }
        if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            call.resolve(ret);
            return;
        }
        String manifestPerm = manifestPermissionForAlias(alias);
        if (ContextCompat.checkSelfPermission(getContext(), manifestPerm) == PackageManager.PERMISSION_GRANTED) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias(alias, call, "onPermissionResult");
    }

    @PermissionCallback
    private void onPermissionResult(PluginCall call) {
        String alias = call.getString("permission", "");
        getContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean("asked_" + alias, true)
            .apply();
        String manifestPerm = manifestPermissionForAlias(alias);

        JSObject ret = new JSObject();
        ret.put("status", resolveStatus(alias, manifestPerm));
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        Uri uri = Uri.fromParts("package", getContext().getPackageName(), null);
        intent.setData(uri);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        JSObject ret = new JSObject();
        ret.put("opened", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void shareCacheFile(PluginCall call) {
        String relativePath = call.getString("path", "");
        String mimeType = call.getString("mimeType", "application/pdf");
        String title = call.getString("title", "Share Receipt");
        String text = call.getString("text", title);

        if (relativePath == null || relativePath.trim().isEmpty()) {
            call.reject("File path is required");
            return;
        }

        try {
            Context ctx = getContext();
            File cacheDir = ctx.getCacheDir().getCanonicalFile();
            File targetFile = new File(cacheDir, relativePath).getCanonicalFile();

            if (!targetFile.getPath().startsWith(cacheDir.getPath() + File.separator) || !targetFile.exists()) {
                call.reject("Cached file not found");
                return;
            }

            // Safely prune stale shared cache files older than 10 minutes
            File sharedDir = new File(cacheDir, "shared");
            if (sharedDir.isDirectory()) {
                File[] children = sharedDir.listFiles();
                if (children != null) {
                    long cutoff = System.currentTimeMillis() - (10 * 60 * 1000L);
                    for (File child : children) {
                        if (child.isFile() && !child.equals(targetFile) && child.lastModified() < cutoff) {
                            //noinspection ResultOfMethodCallIgnored
                            child.delete();
                        }
                    }
                }
            }

            Uri contentUri = FileProvider.getUriForFile(
                ctx,
                ctx.getPackageName() + ".fileprovider",
                targetFile
            );

            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(mimeType);
            shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
            shareIntent.putExtra(Intent.EXTRA_TEXT, text);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            if (getActivity() != null) {
                getActivity().startActivity(chooser);
            } else {
                ctx.startActivity(chooser);
            }

            JSObject ret = new JSObject();
            ret.put("shared", true);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Unable to share file: " + ex.getMessage(), ex);
        }
    }

    private void emitSpeechEvent(String state, String transcript, String partial, String code, String message) {
        JSObject payload = new JSObject();
        payload.put("state", state);
        if (transcript != null) payload.put("transcript", transcript);
        if (partial != null) payload.put("partial", partial);
        if (code != null) payload.put("code", code);
        if (message != null) payload.put("message", message);
        notifyListeners("speechState", payload);
    }

    private Intent buildRecognizerIntent(String language) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        intent.putExtra("android.speech.extra.SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS", 3500L);
        intent.putExtra("android.speech.extra.SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS", 2500L);
        return intent;
    }

    private void destroySpeechRecognizerOnMain() {
        mainHandler.removeCallbacksAndMessages(null);
        if (speechRecognizer != null) {
            try {
                ignoringNextClientError = true;
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (Exception ignored) {
                // Ignore cleanup error
            }
            speechRecognizer = null;
        }
    }

    private void scheduleNextSegment(long delayMs) {
        mainHandler.postDelayed(() -> {
            if (!continuousSessionActive || manualStopRequested) {
                return;
            }
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                continuousSessionActive = false;
                emitSpeechEvent(
                    "error",
                    null,
                    null,
                    "permission_denied",
                    "Microphone permission was revoked. Please allow microphone access."
                );
                return;
            }
            startRecognizerSegmentOnMain();
        }, delayMs);
    }

    private void startRecognizerSegmentOnMain() {
        if (!continuousSessionActive || manualStopRequested) {
            return;
        }
        Context ctx = getContext();
        if (speechRecognizer == null) {
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    ignoringNextClientError = false;
                    emitSpeechEvent("listening", null, null, null, null);
                }

                @Override
                public void onBeginningOfSpeech() {
                    busyRetryCount = 0;
                    emitSpeechEvent("listening", null, null, null, null);
                }

                @Override
                public void onRmsChanged(float rmsdB) {}

                @Override
                public void onBufferReceived(byte[] buffer) {}

                @Override
                public void onEndOfSpeech() {
                    if (manualStopRequested) {
                        emitSpeechEvent("processing", null, null, null, null);
                    }
                }

                @Override
                public void onError(int error) {
                    if (ignoringNextClientError && error == SpeechRecognizer.ERROR_CLIENT) {
                        ignoringNextClientError = false;
                        return;
                    }

                    if (!continuousSessionActive || manualStopRequested) {
                        emitSpeechEvent("stopped", null, null, "manual", null);
                        return;
                    }

                    if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH) {
                        // Never terminate the session on silence; keep listening until manual Stop Listening.
                        emitSpeechEvent("listening", null, null, "silence_continue", null);
                        scheduleNextSegment(200L);
                        return;
                    }

                    if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                        busyRetryCount += 1;
                        if (busyRetryCount <= MAX_BUSY_RETRIES) {
                            destroySpeechRecognizerOnMain();
                            scheduleNextSegment(350L);
                        } else {
                            continuousSessionActive = false;
                            emitSpeechEvent(
                                "error",
                                null,
                                null,
                                "busy",
                                "Speech service is busy right now. Please wait a moment and try again."
                            );
                        }
                        return;
                    }

                    continuousSessionActive = false;
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        emitSpeechEvent(
                            "error",
                            null,
                            null,
                            "permission_denied",
                            "Microphone permission was revoked. Please allow microphone access."
                        );
                    } else if (error == SpeechRecognizer.ERROR_NETWORK ||
                               error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT ||
                               error == SpeechRecognizer.ERROR_SERVER) {
                        emitSpeechEvent(
                            "error",
                            null,
                            null,
                            "network",
                            "Speech recognition needs an active internet connection or offline voice pack."
                        );
                    } else if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ||
                               error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
                        emitSpeechEvent(
                            "error",
                            null,
                            null,
                            "language_unsupported",
                            "Selected language (" + activeLanguage + ") is not supported by your device's speech provider. Download its voice pack or choose another language."
                        );
                    } else if (error == SpeechRecognizer.ERROR_AUDIO) {
                        emitSpeechEvent(
                            "error",
                            null,
                            null,
                            "audio",
                            "Unable to read microphone audio. Another app may be using the microphone."
                        );
                    } else {
                        emitSpeechEvent(
                            "error",
                            null,
                            null,
                            "unknown",
                            "Could not complete speech recognition (error " + error + "). Please try again."
                        );
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    ArrayList<String> matches = results != null
                        ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                    String text = (matches != null && !matches.isEmpty() && matches.get(0) != null)
                        ? matches.get(0).trim()
                        : "";
                    if (!text.isEmpty()) {
                        emitSpeechEvent("segment_final", text, null, null, null);
                    }

                    if (continuousSessionActive && !manualStopRequested) {
                        scheduleNextSegment(150L);
                    } else {
                        continuousSessionActive = false;
                        emitSpeechEvent("stopped", null, null, "manual", null);
                    }
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> matches = partialResults != null
                        ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                    String partial = (matches != null && !matches.isEmpty() && matches.get(0) != null)
                        ? matches.get(0).trim()
                        : "";
                    if (!partial.isEmpty()) {
                        emitSpeechEvent("listening", null, partial, null, null);
                    }
                }

                @Override
                public void onEvent(int eventType, Bundle params) {}
            });
        }

        try {
            suppressEarconBriefly();
            speechRecognizer.startListening(buildRecognizerIntent(activeLanguage));
        } catch (Exception ex) {
            continuousSessionActive = false;
            emitSpeechEvent(
                "error",
                null,
                null,
                "start_failed",
                "Could not start speech recognition: " + ex.getMessage()
            );
        }
    }

    @PluginMethod
    public void startContinuousSpeech(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("MICROPHONE_PERMISSION_REQUIRED");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("SPEECH_UNAVAILABLE: Speech recognition service is unavailable on this device.");
            return;
        }

        String requestedLanguage = call.getString("language", "en-IN");
        activeLanguage = (requestedLanguage != null && !requestedLanguage.trim().isEmpty())
            ? requestedLanguage.trim()
            : "en-IN";

        mainHandler.post(() -> {
            destroySpeechRecognizerOnMain();
            continuousSessionActive = true;
            manualStopRequested = false;
            busyRetryCount = 0;
            startRecognizerSegmentOnMain();
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("language", activeLanguage);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void stopContinuousSpeech(PluginCall call) {
        mainHandler.post(() -> {
            manualStopRequested = true;
            continuousSessionActive = false;
            mainHandler.removeCallbacksAndMessages(null);
            if (speechRecognizer != null) {
                try {
                    suppressEarconBriefly();
                    speechRecognizer.stopListening();
                } catch (Exception ignored) {
                    emitSpeechEvent("stopped", null, null, "manual", null);
                }
                // Ensure UI transitions to stopped even if provider does not emit final onResults
                mainHandler.postDelayed(() -> {
                    if (manualStopRequested) {
                        emitSpeechEvent("stopped", null, null, "manual", null);
                    }
                }, 700L);
            } else {
                emitSpeechEvent("stopped", null, null, "manual", null);
            }
            JSObject ret = new JSObject();
            ret.put("stopped", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void cancelContinuousSpeech(PluginCall call) {
        mainHandler.post(() -> {
            manualStopRequested = true;
            continuousSessionActive = false;
            destroySpeechRecognizerOnMain();
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
        });
    }

    @Override
    protected void handleOnDestroy() {
        contactPickerInFlight.set(false);
        contactsExecutor.shutdownNow();
        mainHandler.post(() -> {
            restoreEarconVolume();
            destroySpeechRecognizerOnMain();
        });
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getLocalContacts(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CONTACTS)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("CONTACTS_PERMISSION_REQUIRED");
            return;
        }

        final Context appContext = getContext().getApplicationContext();
        contactsExecutor.execute(() -> {
            String[] projection = new String[] {
                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER
            };
            String sortOrder = ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC";
            List<JSObject> items = new ArrayList<>();
            Set<String> seen = new HashSet<>();

            try (Cursor cursor = appContext.getContentResolver().query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                projection,
                null,
                null,
                sortOrder
            )) {
                if (cursor != null) {
                    int idIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.CONTACT_ID);
                    int nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                    int numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);

                    while (cursor.moveToNext()) {
                        String rawPhone = numIdx >= 0 ? cursor.getString(numIdx) : "";
                        String phone = rawPhone != null ? rawPhone.trim() : "";
                        if (phone.isEmpty()) continue;

                        String contactId = idIdx >= 0 ? String.valueOf(cursor.getLong(idIdx)) : "";
                        String rawName = nameIdx >= 0 ? cursor.getString(nameIdx) : "";
                        String name = rawName != null ? rawName.trim() : "";
                        String digitsOnly = phone.replaceAll("[^0-9+]", "");
                        String dedupKey = contactId + "|" + digitsOnly;
                        if (!seen.add(dedupKey)) continue;

                        JSObject entry = new JSObject();
                        entry.put("id", contactId + ":" + seen.size());
                        entry.put("name", name);
                        entry.put("phone", phone);
                        items.add(entry);
                    }
                }

                Collections.sort(items, new Comparator<JSObject>() {
                    @Override
                    public int compare(JSObject a, JSObject b) {
                        String na = a.getString("name", "");
                        String nb = b.getString("name", "");
                        boolean aEmpty = na == null || na.trim().isEmpty();
                        boolean bEmpty = nb == null || nb.trim().isEmpty();
                        if (aEmpty && !bEmpty) return 1;
                        if (!aEmpty && bEmpty) return -1;
                        int cmp = (na != null ? na : "").compareToIgnoreCase(nb != null ? nb : "");
                        if (cmp != 0) return cmp;
                        return a.getString("phone", "").compareToIgnoreCase(b.getString("phone", ""));
                    }
                });

                JSArray array = new JSArray();
                for (JSObject item : items) {
                    array.put(item);
                }
                JSObject ret = new JSObject();
                ret.put("status", "success");
                ret.put("contacts", array);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to read local contacts: " + ex.getMessage(), ex);
            }
        });
    }

    private static String sanitizeContactDisplayName(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim().replaceAll("\\s+", " ");
        if (trimmed.isEmpty()) return "";
        // Reject punctuation-only names (e.g. ".", "-", "...")
        if (trimmed.replaceAll("[\\p{Punct}\\s]+", "").isEmpty()) {
            return "";
        }
        // Reject Android/OEM system or permission placeholder strings
        String lower = trimmed.toLowerCase();
        if (trimmed.contains("\uD83D\uDD12") ||
                lower.contains("permission required") ||
                lower.equals("required")) {
            return "";
        }
        return trimmed;
    }

    @PluginMethod
    public void pickSingleContact(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CONTACTS)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("CONTACTS_PERMISSION_REQUIRED");
            return;
        }
        Intent intent = new Intent(
            Intent.ACTION_PICK,
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI
        );
        if (intent.resolveActivity(getContext().getPackageManager()) == null) {
            call.reject("CONTACTS_PICKER_UNAVAILABLE");
            return;
        }
        if (!contactPickerInFlight.compareAndSet(false, true)) {
            call.reject("CONTACT_PICKER_ALREADY_OPEN");
            return;
        }
        try {
            startActivityForResult(call, intent, "onSingleContactPicked");
        } catch (Exception ex) {
            contactPickerInFlight.set(false);
            call.reject("Unable to open phone contacts: " + ex.getMessage(), ex);
        }
    }

    @ActivityCallback
    private void onSingleContactPicked(PluginCall call, ActivityResult result) {
        boolean wasInFlight = contactPickerInFlight.compareAndSet(true, false);
        if (call == null || !wasInFlight) return;

        JSObject ret = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            ret.put("status", "cancelled");
            call.resolve(ret);
            return;
        }
        Uri contactUri = result.getData().getData();
        String[] projection = new String[] {
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        };
        try (Cursor cursor = getContext().getContentResolver().query(contactUri, projection, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                String rawName = nameIdx >= 0 ? cursor.getString(nameIdx) : "";
                String rawPhone = numIdx >= 0 ? cursor.getString(numIdx) : "";
                String cleanPhone = rawPhone != null ? rawPhone.trim() : "";
                String cleanName = sanitizeContactDisplayName(rawName);
                if (cleanPhone.isEmpty() && cleanName.isEmpty()) {
                    ret.put("status", "cancelled");
                    call.resolve(ret);
                    return;
                }
                ret.put("status", "success");
                ret.put("name", cleanName);
                ret.put("phone", cleanPhone);
                call.resolve(ret);
                return;
            }
        } catch (Exception ex) {
            call.reject("Unable to read selected contact: " + ex.getMessage(), ex);
            return;
        }
        ret.put("status", "cancelled");
        call.resolve(ret);
    }

    @PluginMethod
    public void startSpeechRecognition(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("MICROPHONE_PERMISSION_REQUIRED");
            return;
        }

        String language = call.getString("language", "en-IN");
        String prompt = call.getString("prompt", "Speak now to fill field");

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(
            RecognizerIntent.EXTRA_LANGUAGE_MODEL,
            RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
        );
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);

        if (intent.resolveActivity(getContext().getPackageManager()) == null) {
            call.reject("SPEECH_UNAVAILABLE: Speech recognition is not available on this device.");
            return;
        }

        try {
            startActivityForResult(call, intent, "onSpeechRecognitionResult");
        } catch (ActivityNotFoundException ex) {
            call.reject("SPEECH_UNAVAILABLE: Speech recognition service could not be opened.");
        } catch (Exception ex) {
            call.reject("Unable to start speech recognition: " + ex.getMessage(), ex);
        }
    }

    @ActivityCallback
    private void onSpeechRecognitionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result
                .getData()
                .getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            String transcript = (matches != null && !matches.isEmpty() && matches.get(0) != null)
                ? matches.get(0).trim()
                : "";
            ret.put("status", "success");
            ret.put("transcript", transcript);
            call.resolve(ret);
        } else if (result.getResultCode() == Activity.RESULT_CANCELED) {
            ret.put("status", "cancelled");
            ret.put("transcript", "");
            call.resolve(ret);
        } else {
            call.reject("Speech recognition failed (result code " + result.getResultCode() + ").");
        }
    }
}
