import {
  consumeRecordingLinkToken,
  getRecordingLinkReopenUrl,
  getRecordingLinkToken,
  isAllowedReopenUrl,
  parseRecordingLinkFragment,
  resetRecordingLinkTokenForTests,
} from "./recordingLinkToken";

const REOPEN = "https://qa.replay.io/api/recording-open/abc";

describe("isAllowedReopenUrl", () => {
  it.each([
    "https://qa.replay.io/api/recording-open/abc",
    "https://staging.qa.replay.io/api/recording-open/abc",
    "https://loop-qa.replay.io/x",
    "https://loop-qa-j63k5x.netlify.app/x",
    "https://loop-qa-staging.netlify.app/x",
    "https://pr-123--loop-qa-j63k5x.netlify.app/api/recording-open/abc",
    "https://deploy-preview-9--loop-qa-staging.netlify.app/x",
  ])("allows %s", url => {
    expect(isAllowedReopenUrl(url)).toBe(true);
  });

  it.each([
    "http://qa.replay.io/x",
    "https://qa.replay.io:8443/x",
    "https://user:pass@qa.replay.io/x",
    "https://evil.com/x",
    "https://qa.replay.io.evil.com/x",
    "https://evilqa.replay.io/x",
    "https://pr-1--loop-qa-j63k5x.netlify.app.evil.com/x",
    "https://pr-1--loop-qa-other.netlify.app/x",
    "https://loop-qa-j63k5x.netlify.app@evil.com/x",
    "javascript:alert(1)",
    "//qa.replay.io/x",
    "not a url",
    "",
  ])("rejects %s", url => {
    expect(isAllowedReopenUrl(url)).toBe(false);
  });
});

describe("parseRecordingLinkFragment", () => {
  it("returns nothing for a fragment without link params", () => {
    expect(parseRecordingLinkFragment("")).toEqual({ link: null, remainingHash: "" });
    expect(parseRecordingLinkFragment("#other=1")).toEqual({
      link: null,
      remainingHash: "#other=1",
    });
  });

  it("reads the token and an allowed reopen URL", () => {
    const hash = `#token=abc.def&reopen=${encodeURIComponent(REOPEN)}`;
    expect(parseRecordingLinkFragment(hash)).toEqual({
      link: { token: "abc.def", reopenUrl: REOPEN },
      remainingHash: "",
    });
  });

  it("drops a reopen URL that is not on the allowlist", () => {
    const hash = `#token=abc&reopen=${encodeURIComponent("https://evil.com/")}`;
    expect(parseRecordingLinkFragment(hash).link).toEqual({ token: "abc", reopenUrl: null });
  });

  it("keeps other fragment params", () => {
    expect(parseRecordingLinkFragment("#a=1&token=abc&b=2").remainingHash).toBe("#a=1&b=2");
  });

  it("strips link params even when the token is empty", () => {
    expect(parseRecordingLinkFragment("#token=&reopen=x")).toEqual({
      link: null,
      remainingHash: "",
    });
  });
});

describe("consumeRecordingLinkToken", () => {
  let restoreLocation: (() => void) | undefined;
  let replaceState: jest.SpyInstance;

  // jsdom's history doesn't update location.hash, so stand in for both.
  function setLocation(path: string, state: unknown = null) {
    const previous = window.location;
    const location = new URL(path, "https://app.replay.io");
    Object.defineProperty(window, "location", { configurable: true, value: location });
    jest.spyOn(window.history, "state", "get").mockReturnValue(state);
    replaceState = jest
      .spyOn(window.history, "replaceState")
      .mockImplementation((_state, _unused, url) => {
        location.href = new URL(String(url), location.href).href;
      });
    restoreLocation = () => {
      Object.defineProperty(window, "location", { configurable: true, value: previous });
    };
  }

  beforeEach(() => {
    resetRecordingLinkTokenForTests();
  });

  afterEach(() => {
    restoreLocation?.();
    jest.restoreAllMocks();
  });

  it("stores the token and removes it from the address bar", () => {
    setLocation(`/recording/r1?point=5&time=10#token=abc&reopen=${encodeURIComponent(REOPEN)}`, {
      fromNext: true,
    });

    expect(consumeRecordingLinkToken()).toEqual({ token: "abc", reopenUrl: REOPEN });
    expect(replaceState).toHaveBeenCalledWith(
      { fromNext: true },
      "",
      "/recording/r1?point=5&time=10"
    );
    expect(window.location.hash).toBe("");
    expect(getRecordingLinkToken()).toBe("abc");
    expect(getRecordingLinkReopenUrl()).toBe(REOPEN);
  });

  it("keeps the token in memory after the fragment is gone", () => {
    setLocation("/recording/r1#token=abc");
    consumeRecordingLinkToken();

    expect(consumeRecordingLinkToken()).toEqual({ token: "abc", reopenUrl: null });
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(getRecordingLinkToken()).toBe("abc");
  });

  it("does nothing without a link fragment", () => {
    setLocation("/recording/r1#other=1");

    expect(consumeRecordingLinkToken()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    expect(getRecordingLinkToken()).toBeNull();
  });
});
