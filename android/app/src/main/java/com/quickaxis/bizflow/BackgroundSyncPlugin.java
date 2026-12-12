package com.quickaxis.bizflow;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "BackgroundSync")
public class BackgroundSyncPlugin extends Plugin {
    private static final String ONE_TIME_WORK_NAME = "bizflow_outbox_sync_once";
    private static final String PERIODIC_WORK_NAME = "bizflow_outbox_sync_periodic";

    private BroadcastReceiver syncDueReceiver;

    @Override
    public void load() {
        syncDueReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject payload = new JSObject();
                payload.put("triggeredAt", intent.getLongExtra("triggeredAt", System.currentTimeMillis()));
                notifyListeners("syncDue", payload, true);
            }
        };

        IntentFilter filter = new IntentFilter(SyncWorker.ACTION_SYNC_DUE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(syncDueReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(syncDueReceiver, filter);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (syncDueReceiver != null) {
            try {
                getContext().unregisterReceiver(syncDueReceiver);
            } catch (IllegalArgumentException ignored) {
                // Already unregistered
            }
            syncDueReceiver = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void scheduleOneTimeSync(PluginCall call) {
        long delaySeconds = Math.max(0L, call.getInt("delaySeconds", 0).longValue());
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();

        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(SyncWorker.class)
            .setConstraints(constraints)
            .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();

        WorkManager.getInstance(getContext()).enqueueUniqueWork(
            ONE_TIME_WORK_NAME,
            ExistingWorkPolicy.REPLACE,
            request
        );

        JSObject ret = new JSObject();
        ret.put("scheduled", true);
        ret.put("workName", ONE_TIME_WORK_NAME);
        call.resolve(ret);
    }

    @PluginMethod
    public void schedulePeriodicSync(PluginCall call) {
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();

        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(SyncWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();

        WorkManager.getInstance(getContext()).enqueueUniquePeriodicWork(
            PERIODIC_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        );

        JSObject ret = new JSObject();
        ret.put("scheduled", true);
        ret.put("workName", PERIODIC_WORK_NAME);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelAllSync(PluginCall call) {
        WorkManager wm = WorkManager.getInstance(getContext());
        wm.cancelUniqueWork(ONE_TIME_WORK_NAME);
        wm.cancelUniqueWork(PERIODIC_WORK_NAME);
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getSyncScheduleStatus(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(SyncWorker.PREFS_NAME, Context.MODE_PRIVATE);
        long lastRunAt = prefs.getLong(SyncWorker.KEY_LAST_RUN_AT, 0L);
        boolean pendingWake = prefs.getBoolean(SyncWorker.KEY_PENDING_WAKE, false);

        boolean hasActiveWork = false;
        try {
            List<WorkInfo> infos = WorkManager.getInstance(getContext())
                .getWorkInfosForUniqueWork(ONE_TIME_WORK_NAME)
                .get();
            for (WorkInfo info : infos) {
                if (!info.getState().isFinished()) {
                    hasActiveWork = true;
                    break;
                }
            }
        } catch (Exception ignored) {
            // Non-fatal
        }

        JSObject ret = new JSObject();
        ret.put("lastWorkManagerRunAt", lastRunAt);
        ret.put("pendingWake", pendingWake);
        ret.put("hasActiveWork", hasActiveWork);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearPendingWake(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(SyncWorker.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(SyncWorker.KEY_PENDING_WAKE, false).apply();
        call.resolve();
    }
}

