# Mobile notifications

## Review requests in K2 Code

Tap **Waiting for you** at the top of the thread list in K2 Code. The badge counts threads waiting for you across connected environments. Each thread appears once, newest request first. The inbox lists offline environments separately. You can use the inbox without enabling push notifications.

Review the command or request, then tap **Approve** to allow it once or **Decline**. Tap a thread to see all its requests, answer questions, or sign in. If a thread needs several approvals, the next one appears after you or someone else answers the current one.

Lock-screen approval actions aren’t available yet.

## Push notifications

K2 Code builds can’t receive push alerts through T3 Connect. The following setup applies only to builds configured for that notification service.

### Prerequisites

- Sign in to **T3 Connect** on both your phone and host machine (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

### Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen. It refreshes when you open the app and marks unfinished work stale after 10 minutes.

### Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
- Force-stopping K2 Code in Android system Settings pauses push delivery until you reopen the app.
