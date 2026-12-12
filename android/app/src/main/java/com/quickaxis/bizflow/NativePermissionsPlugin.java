package com.quickaxis.bizflow;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "NativePermissions",
    permissions = {
        @Permission(strings = { Manifest.permission.CAMERA }, alias = "camera"),
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications")
    }
)
public class NativePermissionsPlugin extends Plugin {
    private static final String PREFS_NAME = "bizflow_perm_prefs";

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
        ret.put("notifications", resolveStatus("notifications", "android.permission.POST_NOTIFICATIONS"));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestFeaturePermission(PluginCall call) {
        String alias = call.getString("permission", "");
        if (!"camera".equals(alias) && !"microphone".equals(alias) && !"notifications".equals(alias)) {
            call.reject("Unsupported permission alias: " + alias);
            return;
        }
        if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            call.resolve(ret);
            return;
        }
        if (getPermissionState(alias) == PermissionState.GRANTED) {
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
        String manifestPerm = Manifest.permission.CAMERA;
        if ("microphone".equals(alias)) manifestPerm = Manifest.permission.RECORD_AUDIO;
        else if ("notifications".equals(alias)) manifestPerm = "android.permission.POST_NOTIFICATIONS";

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
}
