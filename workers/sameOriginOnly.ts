// Photo analysis stays on this device. MediaPipe has no switch for its usage metrics (task, platform,
// counts and timings, no image data; see "Privacy Notice" in its README), which it posts to Google.
// The workers load everything from the app's own origin, so any other address is refused.
const load = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, self.location.href);
  return url.origin === self.location.origin
    ? load(input, init)
    : Promise.reject(new TypeError(`Blocked request outside the app: ${url.origin}`));
};
