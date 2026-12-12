package com.quickaxis.bizflow;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/**
 * OS-managed WorkManager task scheduled with NetworkType.CONNECTED and exponential backoff.
 * Records wake metadata in SharedPreferences and notifies any active Capacitor WebView bridge
 * so the JS offline-first sync engine drains queued SQLite outbox mutations safely.
 */
public class SyncWorker extends Worker {
    public static final String PREFS_NAME = "bizflow_sync_prefs";
    public static final String KEY_LAST_RUN_AT = "last_workmanager_run_at";
    public static final String KEY_PENDING_WAKE = "pending_wake";
    public static final String ACTION_SYNC_DUE = "com.quickaxis.bizflow.SYNC_DUE";

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        long now = System.currentTimeMillis();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putLong(KEY_LAST_RUN_AT, now)
            .putBoolean(KEY_PENDING_WAKE, true)
            .apply();

        Intent intent = new Intent(ACTION_SYNC_DUE);
        intent.setPackage(ctx.getPackageName());
        intent.putExtra("triggeredAt", now);
        ctx.sendBroadcast(intent);

        return Result.success();
    }
}

