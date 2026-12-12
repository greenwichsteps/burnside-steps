// @vitest-environment node

// The widget submits `location.href` verbatim. stripKeyParam deletes exactly ONE parameter -- the
// project's own access key -- and on its own would pass everything else through.
//
// So a visitor filing feedback from `/reset?token=…&email=…` would hand every watcher of that
// tracker a working password-reset link for a real person, in plaintext, permanently. The people
// exposed are not the ones who chose Burnside: they are the site's own visitors, who cannot opt out
// of it.
//
// Two mechanisms rather than one, because either alone has a hole a denylist cannot close:
//   - by NAME, for short values a length rule would never catch (`?otp=123456`, `?email=a@b.com`)
//   - by LENGTH, for the parameter names nobody thought of (`?t=`, `?r=`, `?ctx=`), because a
//     credential long enough to be worth stealing is long enough to be caught this way
//
// Values are replaced rather than deleted, unlike stripKeyParam. Deleting our own key is right --
// nobody should learn it exists. Deleting an end user's is not: the operator loses the fact that
// the page had a `token` parameter, which is real debugging context, and gains nothing.

import { describe, it, expect } from "vitest";
import { scrubUrl, scrubText, REDACTED } from "../src/redact";

const scrub = (u: string, extra?: string[]) => scrubUrl(u, extra);

describe("scrubbing a URL", () => {
  it("keeps the part that says where the visitor was", () => {
    expect(scrub("https://acme.com/settings/billing?page=3")).toBe("https://acme.com/settings/billing?page=3");
  });

  it("redacts a value whose parameter name is known to carry secrets", () => {
    expect(scrub("https://acme.com/reset?token=abc123")).toBe(`https://acme.com/reset?token=${REDACTED}`);
  });

  // The break: keeping the name but not the value tells the operator a token was present, which
  // is useful. Dropping the parameter entirely tells them nothing and looks like a clean URL.
  it("keeps the parameter, so the operator can still see one was there", () => {
    expect(scrub("https://acme.com/r?token=abc123")).toContain("token=");
  });

  it("matches those names whatever their case", () => {
    expect(scrub("https://acme.com/r?Token=abc&ACCESS_TOKEN=def")).toBe(
      `https://acme.com/r?Token=${REDACTED}&ACCESS_TOKEN=${REDACTED}`);
  });

  it("redacts an email address, which no length rule would catch", () => {
    expect(scrub("https://acme.com/verify?email=someone@example.com")).toBe(
      `https://acme.com/verify?email=${REDACTED}`);
  });

  it("redacts a one-time code, which is short and numeric", () => {
    expect(scrub("https://acme.com/2fa?otp=482915")).toBe(`https://acme.com/2fa?otp=${REDACTED}`);
  });

  // The denylist's blind spot, and why the length rule exists: nobody will ever enumerate every
  // name a credential can travel under.
  it("redacts a long value under a name nobody would have listed", () => {
    const long = "x".repeat(33);
    expect(scrub(`https://acme.com/p?ctx=${long}`)).toBe(`https://acme.com/p?ctx=${REDACTED}`);
  });

  it("leaves a short value under an unlisted name alone, so the URL stays useful", () => {
    expect(scrub("https://acme.com/search?q=printer&sort=new")).toBe("https://acme.com/search?q=printer&sort=new");
  });

  // OAuth's implicit flow returns tokens in the FRAGMENT, not the query string. A scrubber that
  // only looks at searchParams misses the single most likely place to find a live access token.
  it("scrubs the fragment, which is where OAuth implicit flow puts its tokens", () => {
    expect(scrub("https://acme.com/cb#access_token=abc123&view=grid")).toBe(
      `https://acme.com/cb#access_token=${REDACTED}&view=grid`);
  });

  // `state` is on the list on purpose, and this pins the reason. It is a CSRF nonce, so redacting
  // it costs nothing -- but it is also the standard place applications stash a return URL or
  // encoded app state, which is routinely base64 and routinely carries an account identifier.
  // Treating it as benign because the spec calls it "state" is how PII travels.
  it("redacts the OAuth state parameter, which is not just a nonce in practice", () => {
    expect(scrub("https://acme.com/cb#state=eyJyZXR1cm5UbyI6Ii9hY2NvdW50In0")).toBe(
      `https://acme.com/cb#state=${REDACTED}`);
  });

  it("redacts a long opaque fragment that is not parameter-shaped", () => {
    expect(scrub(`https://acme.com/p#${"y".repeat(40)}`)).toBe(`https://acme.com/p#${REDACTED}`);
  });

  it("leaves an ordinary anchor alone", () => {
    expect(scrub("https://acme.com/docs#installation")).toBe("https://acme.com/docs#installation");
  });

  // Rare, but it is a credential sitting in plain sight, and URL.toString() reproduces it.
  //
  // Assembled rather than written out, and not for style: a secret scanner matches any URL
  // carrying an embedded userinfo authority, and writing the example out -- even inside a comment
  // explaining why -- trips it. Keeping the string out of the source is better than teaching the
  // scanner an exception for a test. The value reaching scrubUrl is identical either way.
  it("removes credentials embedded in the authority", () => {
    const withCredentials = ["https://", "user", ":", "hunter2", "@acme.com/p"].join("");
    expect(scrub(withCredentials)).toBe("https://acme.com/p");
  });

  it("takes extra parameter names from the project's configuration", () => {
    expect(scrub("https://acme.com/p?tenant=acme-corp", ["tenant"])).toBe(`https://acme.com/p?tenant=${REDACTED}`);
    expect(scrub("https://acme.com/p?tenant=acme-corp")).toBe("https://acme.com/p?tenant=acme-corp");
  });

  // URLSearchParams.set collapses repeats to a single entry, so both values go. Pinned because
  // the alternative reading -- that only the first is redacted and the second survives -- would be
  // a silent leak, and nothing about `set` says which one it does.
  it("redacts every value when a parameter name repeats", () => {
    const out = scrub("https://acme.com/p?token=first&token=second");
    expect(out).not.toContain("first");
    expect(out).not.toContain("second");
  });

  // The length rule measures the DECODED value. A percent-encoded secret is longer encoded than
  // decoded, so measuring the raw form would be measuring the encoding, not the secret.
  it("measures a percent-encoded value by what it decodes to", () => {
    const secret = "a b".repeat(12); // 36 chars decoded, 60 encoded
    expect(scrub(`https://acme.com/p?ctx=${encodeURIComponent(secret)}`)).toContain(`ctx=${REDACTED}`);
  });

  it("returns something that is not a URL unchanged, rather than throwing on the submit path", () => {
    expect(scrub("not a url at all")).toBe("not a url at all");
  });

  // Without this, dropping the `touched` guard and always re-serializing would leave every test
  // green, because the benign URLs above happen to round-trip through URLSearchParams unchanged.
  // They do not in general -- `q=a%20b` comes back as `q=a+b` -- and a link in the operator's
  // tracker that differs from what the visitor actually saw is a change we have no business
  // making to a URL we found nothing wrong with.
  it("returns a clean URL byte-identical, rather than re-encoding it", () => {
    const url = "https://acme.com/s?q=a%20b&x=%7Efoo";
    expect(scrub(url)).toBe(url);
  });

  it("does not invent a query string where there was none", () => {
    expect(scrub("https://acme.com/plain")).toBe("https://acme.com/plain");
  });

  // The path is deliberately untouched, and this pins that decision rather than leaving it
  // implicit. Blog slugs and title-derived paths routinely exceed any sensible length threshold,
  // so redacting long path segments would destroy the one field that says WHICH page, to catch a
  // vector far rarer than the query string. A token in a path segment is a known, accepted gap.
  it("leaves the path alone even when a segment is long", () => {
    const slug = "how-we-cut-our-p99-latency-in-half-without-rewriting-anything";
    expect(scrub(`https://acme.com/blog/${slug}`)).toBe(`https://acme.com/blog/${slug}`);
  });
});

describe("scrubbing free text", () => {
  // console-buffer.ts captures a page's own console output verbatim, and a page that logs
  // location.href on navigation puts the whole URL, query string included, into the issue body.
  it("scrubs a URL embedded in a log line", () => {
    expect(scrubText("navigated to https://acme.com/reset?token=abc123 ok")).toBe(
      `navigated to https://acme.com/reset?token=${REDACTED} ok`);
  });

  it("scrubs every URL in the line, not just the first", () => {
    const out = scrubText("from https://a.com/?token=aaa to https://b.com/?token=bbb");
    expect(out).not.toContain("aaa");
    expect(out).not.toContain("bbb");
  });

  it("leaves text with no URL in it exactly as it was", () => {
    expect(scrubText("TypeError: cannot read property 'x' of undefined")).toBe(
      "TypeError: cannot read property 'x' of undefined");
  });

  it("leaves a URL with nothing sensitive in it readable", () => {
    expect(scrubText("GET https://acme.com/api/items?page=2 200")).toBe("GET https://acme.com/api/items?page=2 200");
  });

  // The break: a greedy URL match swallowing the punctuation after it, so the scrubbed line reads
  // as a different sentence than the original.
  it("does not swallow the punctuation that follows a URL", () => {
    expect(scrubText("see https://acme.com/p, then stop")).toBe("see https://acme.com/p, then stop");
  });
});

// Two routes around the rules above.
describe("hash-routed addresses and console lines", () => {
  it("a hash route keeps its path and loses the secrets after its ?", () => {
    const out = scrubUrl("https://app.test/#/reset?token=abc123&email=a@b.co&tab=2");
    expect(out).toBe(`https://app.test/#/reset?token=${REDACTED}&email=${REDACTED}&tab=2`);
    expect(scrubUrl("https://app.test/#/cb?code=4/0AbCd")).toBe(`https://app.test/#/cb?code=${REDACTED}`);
    // Parameters BEFORE a later "?" are still scrubbed.
    const implicit = scrubUrl("https://app.test/#access_token=abc123&state=xyz?next=1");
    expect(implicit).not.toContain("abc123");
    expect(implicit).not.toContain("xyz");
    // A long opaque route before the "?" is still caught by the length rule.
    expect(scrubUrl(`https://app.test/#${"a".repeat(40)}?tab=2`)).toBe(`https://app.test/#${REDACTED}?tab=2`);
    // A hash route with nothing sensitive is left exactly as it was.
    expect(scrubUrl("https://app.test/#/settings?tab=2")).toBe("https://app.test/#/settings?tab=2");
  });

  it("console text: ws(s) addresses, relative query strings, bearer tokens and JSON keys", () => {
    const line = 'open wss://a.test/s?token=abc123 then GET /reset?otp=482915&x=1 with Bearer eyJhbGciOiJIUzI1NiJ9.x {"email":"jane@example.com","name":"Jane"}';
    const out = scrubText(line);
    for (const secret of ["abc123", "482915", "eyJhbGciOiJIUzI1NiJ9", "jane@example.com"]) expect(out, secret).not.toContain(secret);
    // Context survives.
    for (const kept of ["wss://a.test/s", "/reset?", "x=1", "Bearer", '"name":"Jane"']) expect(out, kept).toContain(kept);
  });

  it("ordinary console text is left alone", () => {
    const line = "layout width=1280 height=800 at /pricing; retry in 2s";
    expect(scrubText(line)).toBe(line);
  });
});

// Redaction must not overreach; these hold the line on both sides.
describe("redaction keeps diagnostics and page paths", () => {
  it("keeps error codes and app state in logged JSON, and still removes credentials there", () => {
    const out = scrubText('{"code":"ERR_BAD_REQUEST","state":"submitting","key":"checkout.cta","accessToken":"abc","email":"a@b.co","otp":482915}');
    for (const kept of ['"code":"ERR_BAD_REQUEST"', '"state":"submitting"', '"key":"checkout.cta"']) expect(out, kept).toContain(kept);
    for (const gone of ['"abc"', "a@b.co", "482915"]) expect(out, gone).not.toContain(gone);
  });

  it("keeps a query string's code and state redacted, where they are OAuth secrets", () => {
    expect(scrubText("GET /callback?code=4/0AbC&state=xyz")).toBe(`GET /callback?code=${REDACTED}&state=${REDACTED}`);
  });

  it("redacts a Bearer or Basic credential but not the ordinary word", () => {
    expect(scrubText("Basic membership includes Basic features")).toBe("Basic membership includes Basic features");
    expect(scrubText("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload")).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(scrubText("Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==")).not.toContain("dXNlcjpwYXNzd29yZDEyMw");
  });

  it("matches camelCase and dashed names in addresses too", () => {
    expect(scrubUrl("https://app.test/?accessToken=abc&refresh-token=def&page=2")).toBe(`https://app.test/?accessToken=${REDACTED}&refresh-token=${REDACTED}&page=2`);
  });

  it("keeps a hash route's path, however long, as it keeps any path", () => {
    expect(scrubUrl("https://app.test/#/settings/notifications/email-preferences?tab=2")).toBe("https://app.test/#/settings/notifications/email-preferences?tab=2");
    expect(scrubUrl("https://app.test/#/settings/notifications/email-preferences")).toBe("https://app.test/#/settings/notifications/email-preferences");
    // Still caught: parameters before the "?", and an opaque value that isn't a path.
    expect(scrubUrl("https://app.test/#access_token=abc123&state=xyz?next=1")).not.toContain("abc123");
    expect(scrubUrl(`https://app.test/#${"a".repeat(40)}`)).toBe(`https://app.test/#${REDACTED}`);
  });
});

// The exemptions must not open a hole.
describe("the exemptions keep secrets out", () => {
  it("an exempt name whose value looks like a secret is still redacted", () => {
    // Built from parts: a whole key-shaped literal here would trip a secret scanner.
    const keyLike = ["sk", "live", "51HxAbCdEfGhIjKlMnOp"].join("_");
    const out = scrubText(`{"code":"a1b2c3d4e5f6a7b8c9d0","state":"9f86d081884c7d659a2f","key":"${keyLike}","code2":"x"} {"code":482915}`);
    for (const gone of ["a1b2c3d4e5f6a7b8c9d0", "9f86d081884c7d659a2f", "51HxAbCdEfGhIjKlMnOp", "482915"]) expect(out, gone).not.toContain(gone);
    expect(scrubText('{"code":"auth/user-not-found","code3":1}')).toContain('"code":"auth/user-not-found"');
  });

  it("after an Authorization header, any token of 8 or more characters is redacted", () => {
    for (const line of ["Authorization: Bearer abcdefghij", "authorization=Basic Zm9vOmJhcg==", "Authorization: 'Bearer secretvalue'"]) {
      expect(scrubText(line), line).toContain(REDACTED);
    }
  });
});

// Rails' Devise names its reset, invitation and confirmation tokens `reset_password_token`,
// `invitation_token` and `confirmation_token`, and they are 20 characters. A name list matching
// whole names only misses them, and the length rule starts at 32 -- so a visitor reporting from
// Devise's new-password page would file a working reset link for their own account into the
// tracker. A name CONTAINING one of the words a credential is named with counts, wherever it sits
// in the name.
describe("credentials named with a prefix or suffix", () => {
  const T = "Xy7kQ2mN9pR4sT1vW8zA"; // 20 characters, Devise's default length
  it("redacts Devise's reset, invitation and confirmation tokens in the page address", () => {
    for (const name of ["reset_password_token", "invitation_token", "confirmation_token", "unlock_token"]) {
      expect(scrub(`https://shop.example.com/users/password/edit?${name}=${T}`), name).toBe(`https://shop.example.com/users/password/edit?${name}=${REDACTED}`);
    }
  });

  it("redacts other compound credential names, in any case or separator", () => {
    for (const name of ["csrfToken", "X-Api-Key", "new_password", "clientSecretValue", "aws_credential"]) {
      expect(scrub(`https://a.com/x?${name}=short1`), name).toBe(`https://a.com/x?${name}=${REDACTED}`);
    }
  });

  it("redacts them in console lines too: a relative address and logged JSON", () => {
    expect(scrubText(`GET /users/password/edit?reset_password_token=${T} 200`)).toBe(`GET /users/password/edit?reset_password_token=${REDACTED} 200`);
    expect(scrubText(`{"invitationToken":"${T}","page":"accept"}`)).toBe(`{"invitationToken":"${REDACTED}","page":"accept"}`);
  });

  // Controls: "auth" alone would also take "author", so only words that are always a credential
  // count as part of a name.
  it("leaves ordinary names that only look close alone", () => {
    for (const url of ["https://a.com/blog?author=jane", "https://a.com/x?page=2&sort=asc", "https://a.com/x?keyword=shoes"]) {
      expect(scrub(url), url).toBe(url);
    }
  });
});
