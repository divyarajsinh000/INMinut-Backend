const https = require("https");
const Notification = require("../models/Notification");
const Recipient = require("../models/NotificationRecipient");
const GuestUser = require("../models/GuestUser");
const getFirebaseAdmin = require("./firebaseAdmin");

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

const chunkArray = (items, size) => {
  const chunks = [];
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size));
  return chunks;
};

const getIdStrings = (items = []) =>
  items.map((item) => String(item?._id || item)).filter(Boolean);

const isExpoPushToken = (token = "") =>
  typeof token === "string" &&
  (token.startsWith("ExponentPushToken[") ||
    token.startsWith("ExpoPushToken["));

const postJson = (url, payload, headers = {}) =>
  new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "identity",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch (_) {
            parsed = data;
          }

          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            const error = new Error(
              `Expo push request failed with status ${res.statusCode}`,
            );
            error.response = parsed;
            reject(error);
          }
        });
      },
    );

    req.setTimeout(20000, () =>
      req.destroy(new Error("Expo push request timed out")),
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });

const removeInvalidFcmTokens = async (tokens = [], responses = []) => {
  const invalidTokens = [];

  responses.forEach((response, index) => {
    const code = response.error?.code;
    if (
      !response.success &&
      [
        "messaging/invalid-registration-token",
        "messaging/registration-token-not-registered",
      ].includes(code)
    ) {
      invalidTokens.push(tokens[index]);
    }
  });

  if (invalidTokens.length > 0) {
    await GuestUser.updateMany(
      { fcmToken: { $in: invalidTokens } },
      { $set: { fcmToken: "", notificationsEnabled: false } },
    );

    await GuestUser.updateMany(
      { "devices.fcmToken": { $in: invalidTokens } },
      {
        $set: {
          "devices.$[device].fcmToken": "",
          "devices.$[device].notificationsEnabled": false,
        },
      },
      { arrayFilters: [{ "device.fcmToken": { $in: invalidTokens } }] },
    );
  }
};

const removeInvalidExpoTokens = async (tokens = [], tickets = []) => {
  const invalidTokens = [];

  tickets.forEach((ticket, index) => {
    if (
      ticket?.status === "error" &&
      ticket?.details?.error === "DeviceNotRegistered"
    ) {
      invalidTokens.push(tokens[index]);
    }
  });

  if (invalidTokens.length > 0) {
    await GuestUser.updateMany(
      { expoPushToken: { $in: invalidTokens } },
      { $set: { expoPushToken: "", notificationsEnabled: false } },
    );

    await GuestUser.updateMany(
      { "devices.expoPushToken": { $in: invalidTokens } },
      {
        $set: {
          "devices.$[device].expoPushToken": "",
          "devices.$[device].notificationsEnabled": false,
        },
      },
      { arrayFilters: [{ "device.expoPushToken": { $in: invalidTokens } }] },
    );
  }
};

const stripHtml = (html) =>
  (html || "")
    .replace(/<[^>]*>?/gm, "")
    .replace(/&nbsp;/g, " ")
    .trim();

const getNotificationImage = (news) => {
  for (const media of news.media || []) {
    if (media.type !== "image" || !media.url) continue;
    try {
      const url = media.url.startsWith("/uploads/")
        ? new URL(media.url, process.env.PUBLIC_MEDIA_BASE_URL)
        : new URL(media.url);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        url.href.length <= 1000
      )
        return url.href;
    } catch (_) {
      /* skip unavailable local/invalid image */
    }
  }
  return "";
};

const buildNotificationPayload = (news, newsCityIds, notificationId) => {
  let titleText = news.title?.trim();
  if (!titleText) {
    const plainDesc =
      stripHtml(news.description) || "New news update is available.";
    titleText = plainDesc.split("\n")[0].trim();
  }

  const image = getNotificationImage(news);
  const title = Array.from(
    news.isBreaking ? `Breaking: ${titleText}` : titleText,
  )
    .slice(0, 180)
    .join("");
  const body = Array.from(
    stripHtml(news.description || news.content).replace(/\s+/g, " "),
  )
    .slice(0, 180)
    .join("");
  return {
    title,
    body: body === titleText ? "" : body,
    image,
    data: {
      type: "news",
      newsId: String(news._id),
      categoryId: String(news.category?._id || news.category || ""),
      cityIds: newsCityIds.slice(0, 20).join(","),
      ...(notificationId ? { notificationId: String(notificationId) } : {}),
    },
  };
};

const sendExpoPushNotifications = async (
  tokens,
  news,
  newsCityIds,
  notificationId,
) => {
  const uniqueTokens = [...new Set(tokens.filter(isExpoPushToken))];
  if (uniqueTokens.length === 0) {
    return { sent: 0, failed: 0, skipped: true };
  }

  let sent = 0;
  let failed = 0;
  const payload = buildNotificationPayload(news, newsCityIds, notificationId);
  const headers = {};

  // Only needed if you enabled Expo push security in EAS dashboard.
  if (process.env.EXPO_PUSH_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}`;
  }

  for (const tokenChunk of chunkArray(uniqueTokens, 100)) {
    const messages = tokenChunk.map((token) => {
      const msg = {
        to: token,
        sound: "default",
        title: payload.title,
        data: payload.data,
        channelId: "breaking_news",
        priority: "high",
      };
      if (payload.body) msg.body = payload.body;
      if (payload.image) {
        msg.richContent = { image: payload.image };
        msg.mutableContent = true;
      }
      return msg;
    });

    let response;
    try {
      response = await postJson(EXPO_PUSH_URL, messages, headers);
    } catch (error) {
      failed += tokenChunk.length;
      console.error("Expo batch failed:", error.message);
      continue;
    }
    const tickets = Array.isArray(response?.data)
      ? response.data
      : response?.data
        ? [response.data]
        : [];

    const accepted = tickets
      .slice(0, tokenChunk.length)
      .filter((ticket) => ticket?.status === "ok").length;
    sent += accepted;
    failed += tokenChunk.length - accepted;

    if (response?.errors?.length) {
      console.error("Expo push errors:", response.errors);
    }

    try {
      await removeInvalidExpoTokens(tokenChunk, tickets);
    } catch (error) {
      console.error("Expo token cleanup failed:", error.message);
    }
  }

  return { sent, failed, skipped: false };
};

const sendFcmNotifications = async (
  tokens,
  news,
  newsCityIds,
  notificationId,
) => {
  const uniqueTokens = [...new Set(tokens.filter(Boolean))];
  if (uniqueTokens.length === 0) {
    return { sent: 0, failed: 0, skipped: true };
  }

  const firebaseAdmin = getFirebaseAdmin();
  if (!firebaseAdmin) {
    return {
      sent: 0,
      failed: 0,
      skipped: true,
      reason: "Firebase Admin not configured",
    };
  }

  let sent = 0;
  let failed = 0;
  const payload = buildNotificationPayload(news, newsCityIds, notificationId);

  for (const tokenChunk of chunkArray(uniqueTokens, 500)) {
    const notificationData = { title: payload.title };
    if (payload.body) notificationData.body = payload.body;

    let response;
    try {
      response = await firebaseAdmin.messaging().sendEachForMulticast({
        tokens: tokenChunk,
        notification: notificationData,
        data: payload.data,
        android: {
          priority: "high",
          notification: {
            channelId: "breaking_news",
            sound: "default",
            clickAction: "OPEN_NEWS",
            ...(payload.image ? { imageUrl: payload.image } : {}),
          },
        },
        apns: {
          payload: {
            aps: {
              sound: "default",
              badge: 1,
              ...(payload.image ? { mutableContent: true } : {}),
            },
          },
          ...(payload.image ? { fcmOptions: { imageUrl: payload.image } } : {}),
        },
      });
    } catch (error) {
      failed += tokenChunk.length;
      console.error("FCM batch failed:", error.message);
      continue;
    }
    sent += response.successCount;
    failed += response.failureCount;
    try {
      await removeInvalidFcmTokens(tokenChunk, response.responses);
    } catch (error) {
      console.error("FCM token cleanup failed:", error.message);
    }
  }

  return { sent, failed, skipped: false };
};

const cityMatchesUser = (user, newsCityIds) => {
  if (!newsCityIds.length) return true;

  const prefs = (user.cityPreferences || [])
    .map((city) => String(city?._id || city))
    .filter(Boolean);

  // Users with no selected city should still receive city-specific breaking/news alerts.
  if (!prefs.length) return true;

  return prefs.some((cityId) => newsCityIds.includes(cityId));
};

const collectEnabledDeviceTokens = (users = []) => {
  const expoTokens = [];
  const fcmTokens = [];

  users.forEach((user) => {
    const deviceEntries = [];

    // Legacy/latest root token support. Do not require root notificationsEnabled for
    // device records below; older records can have stale root false while device true.
    if (
      (user.expoPushToken || user.fcmToken) &&
      user.notificationsEnabled !== false
    ) {
      deviceEntries.push({
        expoPushToken: user.expoPushToken,
        fcmToken: user.fcmToken,
        notificationsEnabled: true,
      });
    }

    if (Array.isArray(user.devices)) {
      user.devices.forEach((device) => {
        if (device?.notificationsEnabled !== false) {
          deviceEntries.push(device);
        }
      });
    }

    deviceEntries.forEach((device) => {
      if (isExpoPushToken(device.expoPushToken)) {
        expoTokens.push(device.expoPushToken);
      } else if (device.fcmToken) {
        fcmTokens.push(device.fcmToken);
      }
    });
  });

  return {
    expoTokens: [...new Set(expoTokens)],
    fcmTokens: [...new Set(fcmTokens)],
  };
};

const sendNewsNotificationToGuests = async (news) => {
  const newsCityIds = getIdStrings(news.cities || []);

  // Do not filter by root notificationsEnabled here. A guest row can have multiple
  // device records, and each device has its own notificationsEnabled flag.
  const tokenQuery = {
    $or: [
      { expoPushToken: { $exists: true, $ne: "" } },
      { fcmToken: { $exists: true, $ne: "" } },
      { "devices.expoPushToken": { $exists: true, $ne: "" } },
      { "devices.fcmToken": { $exists: true, $ne: "" } },
    ],
  };

  const allTokenUsers = await GuestUser.find(tokenQuery).select(
    "expoPushToken fcmToken notificationsEnabled devices cityPreferences",
  );

  const users = allTokenUsers.filter((user) =>
    cityMatchesUser(user, newsCityIds),
  );
  const { expoTokens, fcmTokens } = collectEnabledDeviceTokens(users);

  console.log("Notification target summary:", {
    newsId: String(news._id),
    newsCityIds,
    matchedUsers: users.length,
    expoTokens: expoTokens.length,
    fcmTokens: fcmTokens.length,
  });

  // History is a snapshot of intended recipients, not proof of delivery.
  const targeted = users.filter((user) => {
    const tokens = collectEnabledDeviceTokens([user]);
    return tokens.expoTokens.length || tokens.fcmTokens.length;
  });
  let history = null;
  let historySaved = false;
  try {
    const payload = buildNotificationPayload(news, newsCityIds);
    history = await Notification.create({
      title: payload.title,
      body: payload.body,
      image: payload.image,
      newsId: news._id,
      categoryId: payload.data.categoryId,
      cityIds: newsCityIds,
      isBreaking: !!news.isBreaking,
    });
    for (const batch of chunkArray(targeted, 500)) {
      await Recipient.insertMany(
        batch.map((user) => ({ notificationId: history._id, guest: user._id })),
        { ordered: false },
      );
    }
    historySaved = true;
  } catch (error) {
    console.error("Notification history write failed:", error.message);
    // Avoid leaving a partly populated history after a failed recipient insert.
    if (history) {
      try {
        await Recipient.deleteMany({ notificationId: history._id });
        await Notification.deleteOne({ _id: history._id });
      } catch (cleanupError) {
        console.error(
          "Notification history cleanup failed:",
          cleanupError.message,
        );
      }
      history = null;
    }
    // Avoid interrupting existing push delivery if history storage fails.
  }
  const results = await Promise.allSettled([
    sendExpoPushNotifications(
      expoTokens,
      news,
      newsCityIds,
      historySaved ? history._id : undefined,
    ),
    sendFcmNotifications(
      fcmTokens,
      news,
      newsCityIds,
      historySaved ? history._id : undefined,
    ),
  ]);
  const resultFor = (result, count) =>
    result.status === "fulfilled"
      ? result.value
      : {
          sent: 0,
          failed: count,
          skipped: false,
          reason: "Provider request failed; delivery may be unknown",
        };
  const expoResult = resultFor(results[0], expoTokens.length);
  const fcmResult = resultFor(results[1], fcmTokens.length);
  if (history) {
    try {
      const sent = expoResult.sent + fcmResult.sent,
        failed = expoResult.failed + fcmResult.failed;
      await Notification.updateOne(
        { _id: history._id },
        {
          $set: {
            sentCount: sent,
            failedCount: failed,
            deliveryStatus:
              expoResult.skipped && fcmResult.skipped
                ? "skipped"
                : failed
                  ? sent
                    ? "partial"
                    : "failed"
                  : "processed",
          },
        },
      );
    } catch (error) {
      console.error(
        "Notification history status update failed:",
        error.message,
      );
    }
  }

  return {
    success: true,
    historySaved,
    notificationId: historySaved ? String(history._id) : null,
    sent: expoResult.sent + fcmResult.sent,
    failed: expoResult.failed + fcmResult.failed,
    skipped: expoResult.skipped && fcmResult.skipped,
    expo: expoResult,
    fcm: fcmResult,
    targets: {
      matchedUsers: users.length,
      expoTokens: expoTokens.length,
      fcmTokens: fcmTokens.length,
    },
  };
};

module.exports = {
  sendNewsNotificationToGuests,
  sendExpoPushNotifications,
  sendFcmNotifications,
};
