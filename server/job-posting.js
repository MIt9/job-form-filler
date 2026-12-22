/**
 * Job Posting Fetcher, Normalizer & Aggregator Resolver
 * Fetches job postings server-side from ATS APIs (Ashby, Greenhouse, Lever, Workable),
 * resolves aggregator tracker links (startup.jobs, welcometothejungle, bebee, jobijoba, linkedin, dou.ua),
 * and provides summary mode screening with geo hints extraction.
 */

const ENTITY_MAP = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
  "&ndash;": "–",
  "&bull;": "•",
  "&middot;": "·",
  "&rsquo;": "’",
  "&lsquo;": "‘",
  "&rdquo;": "”",
  "&ldquo;": "“",
  "&hellip;": "…",
  "&copy;": "©",
  "&reg;": "®",
  "&trade;": "™",
  "&euro;": "€",
  "&pound;": "£",
  "&yen;": "¥",
  "&sect;": "§"
};

function decodeHtmlEntities(text) {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/&#(\d+);/g, (_, code) => {
      try {
        return String.fromCodePoint(parseInt(code, 10));
      } catch {
        return "";
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => {
      try {
        return String.fromCodePoint(parseInt(code, 16));
      } catch {
        return "";
      }
    })
    .replace(/&[a-zA-Z]+;/g, (match) => ENTITY_MAP[match] || match);
}

function htmlToPlainText(html) {
  if (!html || typeof html !== "string") return "";
  let text = html;
  // Remove scripts, styles, noscript, svg
  text = text.replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, "");
  // Replace <br> and <hr> with newlines
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n\n");
  // Replace <li> with bullet point
  text = text.replace(/<li[^>]*>/gi, "\n• ");
  // Block tags to double newlines
  text = text.replace(/<\/(p|div|h[1-6]|ul|ol|table|tr|section|article|blockquote)>/gi, "\n\n");
  // Strip all other HTML tags
  text = text.replace(/<[^>]+>/g, "");
  // Decode entities
  text = decodeHtmlEntities(text);
  // Normalize whitespace
  text = text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text;
}

function extractRequirements(descriptionText) {
  if (!descriptionText || typeof descriptionText !== "string") return null;
  const lines = descriptionText.replace(/[\u00ad\u200b-\u200d]/g, "").replace(/[\u00a0\u2007\u202f]/g, " ").split("\n");
  let startIndex = -1;
  let endIndex = -1;

  const reqHeadingRegex = /^[#*_•–—\s-]*(?:(?:basic|minimum|key|role|core|job|essential|mandatory|required|must[- ]have)\s+)?(?:requirements|qualifications|skills)\b|required for (?:this |the )?role|must[- ]haves?|the profile\b|what you(?:['’]ll|\s+will)? (?:bring|need)|what we(?:['’]re|\s+are)? (?:looking for|expect)|what we expect|who we(?:['’]re|\s+are) looking for|what makes you (?:a )?(?:great |good |perfect )?(?:fit|match|qualified|suitable)|you are a great fit if|we expect that you|what you have|you have these superpowers|what(?:['’]s| is) required|your skills|(?:tech|technical|required|essential)\s+(?:experience|skills|requirements)|re?qui?re?ments\s*:|who you are|your expertise|skills (?:&|and) experience|^[#*_•–—\s-]*(?:(?:технічні |професійні |основні )?вимоги|очікування|(?:що )?(?:ми )?(?:очікуємо|вимагаємо)|(?:що )?(?:ми )?(?:чекаємо|чекаю)(?:\s+від (?:кандидата|тебе|вас))?|що (?:нам )?потрібно(?:\s+від (?:тебе|вас|кандидата))?\s*:?\s*$|кого (?:ми )?(?:зараз )?шукаємо|(?:ми )?шукаємо[^.\n]*:\s*$|(?:необхідні|обов['’]язкові|ключові|потрібні|вимоги до)\s+(?:навички|знання|досвід)|необхідний досвід|(?:обов['’]язкові\s+вимоги|загальні вимоги[^\n]*|обов['’]язково\s*:|що (?:для нас )?важливо|у (?:вас|тебе) мають бути|ця роль для тебе, якщо[^\n]*|які навички[^\n]*важливі[^\n]*|шукаємо\s*:?\s*$)|(?:твій|ваш|ти|ви|тво[яє]|ваш[ае])\s+(?:досвід|навички|профіль)|(?:досвід|навички)[^.\n]*(?:ми шукаємо|нам потрібн)[^.\n]*:\s*$|(?:ти|ви) (?:можеш|можете) претендувати[^\n]*:\s*$|від (?:кандидата|тебе|вас)(?=[\s:]|$)|ідеальний кандидат|ти нам підходиш|наш метч)/i;
  const nextHeadingRegex = /^[#*_•–—\s-]*(?:(?:preferred|bonus|nice[- ]to[- ]have)(?:\s+(?:qualifications|skills))?(?=[\s:*]|$)|benefits|what we offer|we offer|perks|compensation|working conditions|recruitment process|selection process|about (?:us|the team|the company|the client|the product|our customer)|why (?:join|you|choose)|other benefits|perks (?:&|and) benefits|recruitment stages|твої майбутні виклики|які задачі чекають|що компанія гарантує|що ви у нас знайдете|що дає ця позиція|що пропонуємо|як відгукнутися|чому ми|наші цінності|робитимеш|що ви робитимете|на практиці|буде (?:суттєвою |великою )?(?:перевагою|плюсом)|would be a plus|(?:your )?tasks\s*:?\s*$|(?:your )?responsibilities|what you(?:['’]ll|\s+will)? (?:do|be doing|be working)|how (?:to apply|we hire)|interview process|equal opportunit|will (?:definitely )?be a plus|what['’]s in it for you|you will be involved|обов['’]язки|(?:що )?(?:ми )?пропонуємо|про нас|про компанію|про про[єе]кт|буде (?:плюсом|перевагою)|у цій ролі ти)/i;
  // Weak end headings must look like a heading (only the keyword, or a line ending with a colon),
  // so a list line like "Бажано знання SQL" does not end the section.
  const weakEndRegex = /^[#*_•–—\s-]*(?:бажано|бажані|умови(?:\s+роботи)?|переваги|бонуси|що (?:ти|ви) (?:отримаєш|отримаєте)|чим (?:тобі |вам )?(?:доведеться|прийдеться|займатимешся|займатиметесь)|завдання|задачі|що (?:потрібно|доведеться) (?:буде )?робити|відповідальність)(?:\s*[:*]*\s*$|[^\n]*:\s*$)/i;
  // Long same-line headings and bullet lines must have the heading words at the very start,
  // so a perk bullet that merely mentions "skills" is not a requirements heading.
  const isHeadingLike = (re, line) => {
    const m = re.exec(line);
    if (!m) return false;
    const strict = line.length >= 80 || line.startsWith("•");
    if (strict && m.index !== 0) return false;
    return line.length < 80 || /^[^:]{0,60}:/.test(line);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (startIndex === -1) {
      if (isHeadingLike(reqHeadingRegex, line)) {
        startIndex = i;
      }
    } else {
      if ((nextHeadingRegex.test(line) || weakEndRegex.test(line)) && line.length < 80) {
        endIndex = i;
        break;
      }
    }
  }

  if (startIndex !== -1) {
    const sectionLines = endIndex !== -1 ? lines.slice(startIndex, endIndex) : lines.slice(startIndex);
    const text = sectionLines.join("\n").trim();
    return text || null;
  }
  return null;
}

function isPrivateHost(hostname) {
  if (!hostname || typeof hostname !== "string") return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host === "::1" || host === "::" || host === "0.0.0.0") {
    return true;
  }
  // IPv6 link-local (fe80::/10) or unique local (fc00::/7)
  if (/^fe[89ab][0-9a-f]:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) {
    return true;
  }
  // Check IPv4 dotted-quad
  const ipv4Match = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4Match) {
    const [_, a, b, c, d] = ipv4Match.map(Number);
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
    if (a === 0) return true; // 0.0.0.0/8
  }
  return false;
}

function validateUrl(url) {
  if (!url || typeof url !== "string") {
    throw new Error("Invalid URL: URL must be a non-empty string");
  }
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch (err) {
    throw new Error(`Invalid URL: ${err.message}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid URL protocol "${parsed.protocol}". Only http: and https: URLs are allowed.`);
  }
  return parsed;
}

function isAggregatorHost(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  const path = parsedUrl.pathname.toLowerCase();
  if (host === "startup.jobs" || host.endsWith(".startup.jobs")) return true;
  if (host === "welcometothejungle.com" || host.endsWith(".welcometothejungle.com")) return true;
  if (host === "bebee.com" || host.endsWith(".bebee.com")) return true;
  if (host === "jobijoba" || /(?:^|\.)jobijoba\.[a-z]+$/i.test(host)) return true;
  if ((host === "linkedin.com" || host.endsWith(".linkedin.com")) && (path === "/jobs" || path.startsWith("/jobs/"))) return true;
  return false;
}

function isDouHost(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  return host === "jobs.dou.ua" || host === "dou.ua" || host.endsWith(".dou.ua");
}

function isDjinniHost(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  return host === "djinni.co" || host.endsWith(".djinni.co");
}

function isKnownAtsHost(hostname) {
  if (!hostname || typeof hostname !== "string") return false;
  const host = hostname.toLowerCase();
  const atsDomains = [
    "ashbyhq.com",
    "greenhouse.io",
    "lever.co",
    "workable.com",
    "teamtailor.com",
    "recruitee.com",
    "smartrecruiters.com",
    "breezy.hr",
    "bamboohr.com",
    "applytojob.com"
  ];
  for (const domain of atsDomains) {
    if (host === domain || host.endsWith("." + domain)) return true;
  }
  if (/(?:^|\.)personio\.[a-z]+$/i.test(host)) return true;
  return false;
}

function detectAdapter(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  if (host === "jobs.ashbyhq.com" || host.endsWith(".ashbyhq.com")) {
    return "ashby";
  }
  if (host.endsWith("greenhouse.io")) {
    return "greenhouse";
  }
  if (host.endsWith("lever.co")) {
    return "lever";
  }
  if (host.endsWith("workable.com")) {
    return "workable";
  }
  if (host === "djinni.co" || host.endsWith(".djinni.co")) {
    return "djinni";
  }
  if (host === "himalayas.app" || host === "www.himalayas.app") {
    return "himalayas";
  }
  return "generic";
}

function extractGeoHints(descriptionText) {
  if (!descriptionText || typeof descriptionText !== "string") return [];
  const geoRegex = /\b(?:locations?|time\s*zones?|timezones?|based in|eligible|eligibility|authori[sz]ations?|work permits?|visas?|residen(?:t|ce)s?|must (?:live|reside)|EU only|UK only|US only|CET|EST|PST|countr(?:y|ies))\b/i;

  const rawSegments = descriptionText
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.replace(/^[\s•*-]+/, "").trim())
    .filter(Boolean);

  const hints = [];
  const seen = new Set();

  for (const seg of rawSegments) {
    if (geoRegex.test(seg)) {
      const sentence = seg.length > 200 ? seg.slice(0, 200).trim() : seg;
      const key = sentence.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        hints.push(sentence);
        if (hints.length === 6) break;
      }
    }
  }

  return hints;
}

function findOutboundAtsLink(html, baseUrl) {
  if (!html || typeof html !== "string") return null;

  function checkCandidate(candidate) {
    if (!candidate || typeof candidate !== "string") return null;
    try {
      const u = new URL(candidate.trim(), baseUrl);
      if ((u.protocol === "http:" || u.protocol === "https:") &&
          isKnownAtsHost(u.hostname) &&
          !isPrivateHost(u.hostname)) {
        return u.href;
      }
    } catch {}
    return null;
  }

  // 1. JSON-LD scripts
  const jsonLdRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = jsonLdRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed["@graph"]) ? parsed["@graph"] : [parsed]);
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        if (item.potentialAction) {
          const actions = Array.isArray(item.potentialAction) ? item.potentialAction : [item.potentialAction];
          for (const act of actions) {
            if (!act) continue;
            const targetUrl = typeof act.target === "string" ? act.target : (act.target?.urlTemplate || act.target?.url || act.url);
            const found = checkCandidate(targetUrl);
            if (found) return found;
          }
        }
        if (item.directApply) {
          const found = checkCandidate(typeof item.directApply === "string" ? item.directApply : item.directApply.url);
          if (found) return found;
        }
        if (item.applyUrl) {
          const found = checkCandidate(item.applyUrl);
          if (found) return found;
        }
        if (item.url) {
          const found = checkCandidate(item.url);
          if (found) return found;
        }
        if (item.hiringOrganization?.sameAs) {
          const sameAs = Array.isArray(item.hiringOrganization.sameAs)
            ? item.hiringOrganization.sameAs
            : [item.hiringOrganization.sameAs];
          for (const s of sameAs) {
            const found = checkCandidate(s);
            if (found) return found;
          }
        }
      }
    } catch {}
  }

  // 2. href attributes in HTML
  const hrefRegex = /href=["']([^"'#][^"']*)["']/gi;
  while ((match = hrefRegex.exec(html)) !== null) {
    const candidate = decodeHtmlEntities(match[1]);
    const found = checkCandidate(candidate);
    if (found) return found;
  }

  return null;
}

async function resolveApplyUrl(url, { fetchImpl = fetch } = {}) {
  const originalUrl = url.trim();
  let currentUrl = originalUrl;
  let parsed = validateUrl(currentUrl);

  if (isPrivateHost(parsed.hostname)) {
    throw new Error(`Refused: private IP or disallowed host "${parsed.hostname}"`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  let redirectCount = 0;
  let finalRes = null;
  let html = "";

  try {
    while (redirectCount <= 5) {
      const res = await fetchImpl(currentUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        },
        redirect: "follow",
        signal: controller.signal
      });

      const isRedirect = res.status >= 300 && res.status < 400;
      const location = res.headers?.get ? res.headers.get("location") : (res.headers?.location || res.headers?.Location || null);

      if (isRedirect && location) {
        redirectCount++;
        if (redirectCount > 5) {
          throw new Error("Too many redirects (max 5 allowed)");
        }
        let nextUrlObj;
        try {
          nextUrlObj = new URL(location, currentUrl);
        } catch (err) {
          throw new Error(`Invalid redirect URL "${location}": ${err.message}`);
        }
        if (nextUrlObj.protocol !== "http:" && nextUrlObj.protocol !== "https:") {
          throw new Error(`Refused redirect to non-http(s) protocol "${nextUrlObj.protocol}"`);
        }
        if (isPrivateHost(nextUrlObj.hostname)) {
          throw new Error(`Refused redirect to private IP or disallowed host "${nextUrlObj.hostname}"`);
        }
        currentUrl = nextUrlObj.href;
        continue;
      }

      if (res.url && typeof res.url === "string") {
        let resUrlObj;
        try {
          resUrlObj = new URL(res.url);
        } catch (err) {
          throw new Error(`Invalid response URL "${res.url}": ${err.message}`);
        }
        if (resUrlObj.protocol !== "http:" && resUrlObj.protocol !== "https:") {
          throw new Error(`Refused redirect to non-http(s) protocol "${resUrlObj.protocol}"`);
        }
        if (isPrivateHost(resUrlObj.hostname)) {
          throw new Error(`Refused redirect to private IP or disallowed host "${resUrlObj.hostname}"`);
        }
        currentUrl = res.url;
      }

      finalRes = res;
      break;
    }

    if (redirectCount > 5) {
      throw new Error("Too many redirects (max 5 allowed)");
    }

    if (!finalRes) {
      throw new Error(`Failed to fetch ${url}`);
    }

    const finalParsed = new URL(currentUrl);
    const hostChanged = finalParsed.hostname.toLowerCase() !== parsed.hostname.toLowerCase();

    if (isKnownAtsHost(finalParsed.hostname)) {
      return {
        resolvedFrom: originalUrl,
        url: currentUrl,
        resolved: true
      };
    }

    if (typeof finalRes.text === "function") {
      html = await finalRes.text();
    }

    // An error page is not a posting: report it instead of parsing it (mocks without `ok` count as success).
    if (finalRes.ok === false) {
      if (isBotChallengeHtml(html)) throw botChallengeError(currentUrl);
      throw new Error(`Fetch error: HTTP ${finalRes.status} ${finalRes.statusText || ""} for ${currentUrl}`.trim());
    }

    const isAgg = isAggregatorHost(finalParsed);
    const isDou = isDouHost(finalParsed);

    if (isAgg || isDou || isAggregatorHost(parsed)) {
      const atsLink = findOutboundAtsLink(html, currentUrl);
      if (atsLink) {
        return {
          resolvedFrom: originalUrl,
          url: atsLink,
          resolved: true
        };
      }
      return {
        resolvedFrom: originalUrl,
        url: isDou ? currentUrl : originalUrl,
        resolved: false,
        html
      };
    }

    if (hostChanged) {
      return {
        resolvedFrom: originalUrl,
        url: currentUrl,
        resolved: true,
        html
      };
    }

    return {
      resolvedFrom: originalUrl,
      url: originalUrl,
      resolved: false,
      html
    };
  } catch (err) {
    if (err.name === "AbortError" || controller.signal.aborted) {
      throw new Error(`Request timed out after 20s for ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(url, fetchImpl, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetchImpl(url, {
      ...options,
      signal: controller.signal
    });
    return res;
  } catch (err) {
    if (err.name === "AbortError" || controller.signal.aborted) {
      throw new Error(`Request timed out after 20s for ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// URL pathnames arrive percent-encoded ("solana%20foundation"); decode once so encodeURIComponent below does not double-encode.
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function fetchAshbyPosting(parsedUrl, fetchImpl) {
  const segments = parsedUrl.pathname.split("/").filter(Boolean).map(safeDecode);
  const company = segments[0];
  const jobId = segments[1];
  if (!company || !jobId) {
    throw new Error(`Invalid Ashby URL "${parsedUrl.href}": expected jobs.ashbyhq.com/{company}/{jobId}`);
  }

  const apiUrl = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(company)}?includeCompensation=true`;
  const res = await fetchWithTimeout(apiUrl, fetchImpl);
  if (!res.ok) {
    throw new Error(`Ashby API error: HTTP ${res.status} ${res.statusText}`);
  }
  const data = await res.json();
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  const job = jobs.find(
    (j) =>
      j.id === jobId ||
      (j.jobUrl && j.jobUrl.includes(jobId)) ||
      (j.applyUrl && j.applyUrl.includes(jobId))
  );

  if (!job) {
    throw new Error(`Job posting not found for ID "${jobId}" at Ashby company "${company}"`);
  }

  let descriptionText = "";
  if (job.descriptionHtml) {
    descriptionText = htmlToPlainText(job.descriptionHtml);
  } else if (job.descriptionPlain) {
    descriptionText = job.descriptionPlain.trim();
  }

  const requirementsText = extractRequirements(descriptionText);
  const companyName = company.charAt(0).toUpperCase() + company.slice(1);

  let remote = null;
  if (typeof job.isRemote === "boolean") {
    remote = job.isRemote;
  } else if (job.workplaceType) {
    remote = /remote/i.test(job.workplaceType);
  }

  const compensation =
    job.compensationTierSummary ||
    job.compensation?.compensationTierSummary ||
    (typeof job.compensation === "string" ? job.compensation : null) ||
    data.compensation?.compensationTierSummary ||
    null;

  return {
    source: "ashby",
    url: job.jobUrl || parsedUrl.href,
    title: job.title || "",
    company: companyName,
    location: job.location || (job.secondaryLocations?.[0]?.location) || "",
    remote,
    compensation,
    descriptionText,
    requirementsText,
    questions: Array.isArray(job.questions) ? job.questions : [],
    fetchedAt: new Date().toISOString()
  };
}

async function fetchGreenhousePosting(parsedUrl, fetchImpl) {
  let boardToken = null;
  let jobId = null;

  if (parsedUrl.searchParams.get("for") && parsedUrl.searchParams.get("token")) {
    boardToken = parsedUrl.searchParams.get("for");
    jobId = parsedUrl.searchParams.get("token");
  } else {
    const segments = parsedUrl.pathname.split("/").filter(Boolean).map(safeDecode);
    const jobsIdx = segments.indexOf("jobs");
    if (jobsIdx !== -1 && jobsIdx > 0 && segments[jobsIdx + 1]) {
      boardToken = segments[jobsIdx - 1];
      jobId = segments[jobsIdx + 1];
    } else if (segments.length >= 2) {
      boardToken = segments[0];
      jobId = segments[1];
    }
  }

  if (!boardToken || !jobId) {
    throw new Error(`Invalid Greenhouse URL "${parsedUrl.href}": missing board token or job ID`);
  }

  // EU-hosted boards (job-boards.eu.greenhouse.io) are still served by the global boards-api host; boards-api.eu.greenhouse.io does not exist.
  const apiHost = "boards-api.greenhouse.io";
  const apiUrl = `https://${apiHost}/v1/boards/${encodeURIComponent(boardToken)}/jobs/${encodeURIComponent(jobId)}?questions=true`;

  const res = await fetchWithTimeout(apiUrl, fetchImpl);
  if (!res.ok) {
    throw new Error(`Greenhouse API error: HTTP ${res.status} ${res.statusText}`);
  }
  const data = await res.json();

  const decodedHtml = decodeHtmlEntities(data.content || "");
  const descriptionText = htmlToPlainText(decodedHtml);
  const requirementsText = extractRequirements(descriptionText);

  let remote = null;
  const locName = data.location?.name || "";
  if (/remote/i.test(locName) || /remote/i.test(data.title || "")) {
    remote = true;
  } else if (Array.isArray(data.metadata)) {
    const workplaceMeta = data.metadata.find((m) => /workplace|remote/i.test(m.name || ""));
    if (workplaceMeta && workplaceMeta.value) {
      remote = /remote/i.test(String(workplaceMeta.value));
    }
  }

  let compensation = null;
  if (Array.isArray(data.metadata)) {
    const compMeta = data.metadata.find((m) => /salary|compensation|pay/i.test(m.name || ""));
    if (compMeta && compMeta.value) {
      compensation = String(compMeta.value);
    }
  }

  const companyName = data.company_name || (boardToken.charAt(0).toUpperCase() + boardToken.slice(1));

  return {
    source: "greenhouse",
    url: parsedUrl.href,
    title: data.title || "",
    company: companyName,
    location: locName,
    remote,
    compensation,
    descriptionText,
    requirementsText,
    questions: Array.isArray(data.questions) ? data.questions : [],
    fetchedAt: new Date().toISOString()
  };
}

async function fetchLeverPosting(parsedUrl, fetchImpl) {
  const segments = parsedUrl.pathname.split("/").filter(Boolean).map(safeDecode);
  const company = segments[0];
  const jobId = segments[1];
  if (!company || !jobId) {
    throw new Error(`Invalid Lever URL "${parsedUrl.href}": expected jobs.lever.co/{company}/{jobId}`);
  }

  const isEu = parsedUrl.hostname.includes("eu.lever.co");
  const apiHost = isEu ? "api.eu.lever.co" : "api.lever.co";
  const apiUrl = `https://${apiHost}/v0/postings/${encodeURIComponent(company)}/${encodeURIComponent(jobId)}`;

  const res = await fetchWithTimeout(apiUrl, fetchImpl);
  if (!res.ok) {
    throw new Error(`Lever API error: HTTP ${res.status} ${res.statusText}`);
  }
  const data = await res.json();

  const descParts = [];
  if (data.descriptionPlain) {
    descParts.push(data.descriptionPlain.trim());
  } else if (data.description) {
    descParts.push(htmlToPlainText(data.description));
  }

  let requirementsFromList = null;
  if (Array.isArray(data.lists)) {
    for (const list of data.lists) {
      const heading = list.text || "";
      const listContent = htmlToPlainText(list.content || "");
      const formatted = heading ? `${heading}\n${listContent}` : listContent;
      descParts.push(formatted);

      if (
        !requirementsFromList &&
        /requirements|qualifications|what you(?:['’]ll| will)? (?:bring|need)|what we(?:['’]re| are)? looking for/i.test(heading)
      ) {
        requirementsFromList = formatted;
      }
    }
  }

  if (data.additionalPlain) {
    descParts.push(data.additionalPlain.trim());
  } else if (data.additional) {
    descParts.push(htmlToPlainText(data.additional));
  }

  const descriptionText = descParts.join("\n\n").trim();
  const requirementsText = requirementsFromList || extractRequirements(descriptionText);

  let remote = null;
  if (data.workplaceType === "remote") {
    remote = true;
  } else if (data.workplaceType === "onsite") {
    remote = false;
  } else if (data.categories?.location) {
    remote = /remote/i.test(data.categories.location);
  }

  let compensation = null;
  if (typeof data.salaryRange === "string") {
    compensation = data.salaryRange;
  } else if (data.salaryRange && (data.salaryRange.min != null || data.salaryRange.max != null)) {
    const curr = data.salaryRange.currency || "";
    const range = [data.salaryRange.min, data.salaryRange.max].filter((v) => v != null).join(" - ");
    const interval = data.salaryRange.interval ? ` (${data.salaryRange.interval})` : "";
    compensation = `${curr ? curr + " " : ""}${range}${interval}`.trim();
  }

  const companyName = company.charAt(0).toUpperCase() + company.slice(1);

  return {
    source: "lever",
    url: data.hostedUrl || parsedUrl.href,
    title: data.text || "",
    company: companyName,
    location: data.categories?.location || data.country || "",
    remote,
    compensation,
    descriptionText,
    requirementsText,
    questions: [],
    fetchedAt: new Date().toISOString()
  };
}

async function fetchWorkablePosting(parsedUrl, fetchImpl) {
  const segments = parsedUrl.pathname.split("/").filter(Boolean).map(safeDecode);
  let account = null;
  let shortcode = null;

  if (segments[1] === "j") {
    account = segments[0];
    shortcode = segments[2];
  } else if (segments[0] === "j") {
    shortcode = segments[1];
  } else if (segments.length >= 2) {
    account = segments[0];
    shortcode = segments[1];
  } else {
    shortcode = segments[0];
  }

  if (!shortcode) {
    throw new Error(`Invalid Workable URL "${parsedUrl.href}": missing shortcode`);
  }

  // Shortlink apply.workable.com/j/{code}: the account-less widget endpoint now answers 404, but the shortlink
  // itself 301-redirects to /{account}/j/{code} (checked 2026-11-05), so read the account from that redirect.
  if (!account) {
    const hop = await fetchWithTimeout(`https://apply.workable.com/j/${encodeURIComponent(shortcode)}`, fetchImpl, { redirect: "manual" });
    const location = hop.headers?.get ? hop.headers.get("location") : null;
    const m = location && new URL(location, "https://apply.workable.com").pathname.match(/^\/([^/]+)\/j\/([^/]+)/);
    if (m && m[1] !== "j") account = safeDecode(m[1]);
  }

  let apiUrl;
  if (account) {
    apiUrl = `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(account)}/jobs/${encodeURIComponent(shortcode)}`;
  } else {
    apiUrl = `https://apply.workable.com/api/v1/widget/jobs/${encodeURIComponent(shortcode)}`;
  }

  const res = await fetchWithTimeout(apiUrl, fetchImpl);
  if (!res.ok) {
    throw new Error(`Workable API error: HTTP ${res.status} ${res.statusText}`);
  }
  const data = await res.json();

  const descParts = [];
  if (data.description) descParts.push(htmlToPlainText(data.description));
  if (data.requirements) descParts.push("Requirements\n" + htmlToPlainText(data.requirements));
  if (data.benefits) descParts.push("Benefits\n" + htmlToPlainText(data.benefits));

  const descriptionText = descParts.join("\n\n").trim();
  const requirementsText = data.requirements
    ? htmlToPlainText(data.requirements)
    : extractRequirements(descriptionText);

  let remote = null;
  if (typeof data.remote === "boolean") {
    remote = data.remote;
  } else if (data.workplace) {
    remote = /remote/i.test(data.workplace);
  }

  let compensation = null;
  if (typeof data.salary === "string") {
    compensation = data.salary;
  } else if (data.salary && typeof data.salary === "object") {
    const range = [data.salary.min, data.salary.max].filter((v) => v != null).join(" - ");
    compensation = `${range}${data.salary.currency ? " " + data.salary.currency : ""}`.trim() || null;
  }

  const loc = [data.location?.city, data.location?.region, data.location?.country].filter(Boolean).join(", ");
  const companyName = account ? account.charAt(0).toUpperCase() + account.slice(1) : "";

  return {
    source: "workable",
    url: parsedUrl.href,
    title: data.title || "",
    company: companyName,
    location: loc,
    remote,
    compensation,
    descriptionText,
    requirementsText,
    questions: Array.isArray(data.questions) ? data.questions : [],
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Himalayas adapter. Job pages sit behind a Cloudflare challenge for plain HTTP, so read the
 * public single-job API instead: https://himalayas.app/jobs/api/companies/{company}/jobs/{slug}
 * (200 open, 410 closed, 404 never listed; 60 requests/min without a key).
 * Himalayas does not expose the employer ATS link: applicationLink points back to himalayas.app.
 */
async function fetchHimalayasPosting(parsedUrl, fetchImpl) {
  const m = parsedUrl.pathname.match(/^\/companies\/([^/]+)\/jobs\/([^/]+)\/?$/);
  if (!m) {
    throw new Error(`Invalid Himalayas URL "${parsedUrl.href}": expected himalayas.app/companies/{company}/jobs/{slug}`);
  }
  const [, company, slug] = m;
  const apiUrl = `https://himalayas.app/jobs/api/companies/${company}/jobs/${slug}`;
  const res = await fetchWithTimeout(apiUrl, fetchImpl, { headers: { Accept: "application/json" } });
  if (res.status === 410) throw new Error(`Himalayas job is closed (HTTP 410): ${parsedUrl.href}`);
  if (res.status === 404) throw new Error(`Himalayas job not found (HTTP 404, never listed by the API): ${parsedUrl.href}`);
  if (!res.ok) throw new Error(`Himalayas API error: HTTP ${res.status} ${res.statusText}`);
  const data = await res.json();
  const job = data && data.job;
  if (!job || !job.title) throw new Error(`Himalayas API returned no job for ${apiUrl}`);

  const descriptionText = job.description ? htmlToPlainText(job.description) : "";
  const restrictions = Array.isArray(job.locationRestrictions) ? job.locationRestrictions : [];
  // Long lists (some jobs list ~250 countries) would waste tokens in summaries; the full list stays in locationRestrictions.
  const location = restrictions.length > 10 ? `${restrictions.length} countries` : restrictions.join(", ");

  let compensation = null;
  if (job.minSalary || job.maxSalary) {
    const range = job.minSalary && job.maxSalary && job.minSalary !== job.maxSalary
      ? `${job.minSalary}–${job.maxSalary}`
      : String(job.minSalary || job.maxSalary);
    compensation = [range, job.currency, job.salaryPeriod].filter(Boolean).join(" ");
  }

  return {
    source: "himalayas",
    url: job.guid || `https://himalayas.app/companies/${company}/jobs/${slug}`,
    title: job.title,
    company: job.companyName || company,
    location,
    locationRestrictions: restrictions,
    remote: null, // the API has no explicit remote flag; do not infer it from the board's positioning
    compensation,
    employmentType: job.employmentType || null,
    seniority: Array.isArray(job.seniority) ? job.seniority : [],
    postedAt: typeof job.pubDate === "number" ? new Date(job.pubDate * 1000).toISOString() : null,
    expiresAt: typeof job.expiryDate === "number" ? new Date(job.expiryDate * 1000).toISOString() : null,
    descriptionText,
    requirementsText: extractRequirements(descriptionText),
    questions: [],
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Djinni-specific HTML adapter.
 *
 * Djinni vacancy URL shape: https://djinni.co/jobs/<id>-<slug>/
 * A bare /jobs/<id>/ (no slug) returns 404 on the live site.
 *
 * The vacancy page is publicly readable without login. Structured
 * facts (experience, remote, countries, English level, employment,
 * domain, company type, test task, recruiter activity, views,
 * applications) live in the <aside> sidebar; the description and
 * required skills are in the main column.
 *
 * Salary-fit hints and the apply form are login-only and are
 * handled by the content script (item 2), not this server fetch.
 */
async function fetchDjinniPosting(parsedUrl, fetchImpl) {
  // Validate URL shape: must have /jobs/<id>-<slug>/ pattern
  const path = parsedUrl.pathname;
  const jobsMatch = path.match(/^\/jobs\/(\d+(?:-[^/]+)?)\/?\s*$/);
  if (!jobsMatch) {
    throw new Error(
      `Invalid Djinni URL "${parsedUrl.href}": path must match /jobs/<id>-<slug>/. ` +
        "A bare /jobs/<id>/ returns 404 on djinni.co — include the slug."
    );
  }

  const jobPathSegment = jobsMatch[1];
  // Bare numeric ID with no slug → reject early with a clear message
  if (/^\d+$/.test(jobPathSegment)) {
    throw new Error(
      `Djinni requires a slug in the URL (e.g. /jobs/854193-senior-engineer/), ` +
        `not just /jobs/${jobPathSegment}/. ` +
        "Use the RSS feed to resolve the slug: GET https://djinni.co/jobs/rss/?primary_keyword=<kw>"
    );
  }

  const res = await fetchWithTimeout(parsedUrl.href, fetchImpl, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "uk,en;q=0.8"
    }
  });

  if (!res.ok) {
    throw new Error(`Djinni fetch error: HTTP ${res.status} ${res.statusText}`);
  }

  const html = await res.text();
  return parseDjinniHtml(html, parsedUrl.href);
}

/**
 * Parse a fetched Djinni vacancy HTML string.
 * Exposed separately so tests can inject fixture HTML directly.
 */
function parseDjinniHtml(html, url) {
  // --- Title ---------------------------------------------------------------
  const ogTitleMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  let title = ogTitleMatch
    ? decodeHtmlEntities(ogTitleMatch[1])
        .replace(/\s*в\s+.+$/, "")
        .trim()
    : titleTagMatch
    ? decodeHtmlEntities(titleTagMatch[1])
        .replace(/\s*[–\-]\s*Djinni\s*$/i, "")
        .replace(/\s*в\s+.+$/, "")
        .trim()
    : h1Match
    ? htmlToPlainText(h1Match[1]).trim()
    : "";

  // --- Company -------------------------------------------------------------
  // Pattern: "Title в Company – Djinni" or "Title в Company " in og:title
  let company = "";
  const ogFull = ogTitleMatch ? decodeHtmlEntities(ogTitleMatch[1]) : "";
  const companyMatch = ogFull.match(/\s+в\s+(.+?)\s*$/);
  if (companyMatch) company = companyMatch[1].trim();

  // Fallback: company link in header
  if (!company) {
    const compLinkMatch = html.match(/href="\/jobs\/\?company=\d+[^"]*"[^>]*>\s*<span[^>]*>\s*([^<]+)\s*<\/span>/i);
    if (compLinkMatch) company = decodeHtmlEntities(compLinkMatch[1]).trim();
  }

  // --- Description ---------------------------------------------------------
  const descMatch = html.match(/<div[^>]*class="[^"]*job-post__description[^"]*">([\s\S]*?)<\/div>/i);
  const descriptionText = descMatch
    ? htmlToPlainText(descMatch[1])
    : htmlToPlainText(extractDjinniMainContent(html));

  // --- Required skills -----------------------------------------------------
  // Djinni uses <h2>Необхідні навички</h2> followed by tag links or plain text
  let requiredSkills = null;
  const skillsHeadingIdx = html.indexOf("Необхідні навички");
  if (skillsHeadingIdx >= 0) {
    const afterHeading = html.slice(skillsHeadingIdx).replace(/^[\s\S]*?<\/h2>/i, "");
    const nextH2 = afterHeading.search(/<h2/i);
    const skillsArea = nextH2 >= 0 ? afterHeading.slice(0, nextH2) : afterHeading.slice(0, 1000);
    const text = htmlToPlainText(skillsArea).replace(/\s+/g, " ").trim();
    if (text) requiredSkills = text;
  }

  // --- Language requirements -----------------------------------------------
  let languageRequirement = null;
  const langHeadingIdx = html.indexOf("Вимоги до володіння мовами");
  if (langHeadingIdx >= 0) {
    const langArea = html.slice(langHeadingIdx, langHeadingIdx + 1500);
    const rows = Array.from(
      langArea.matchAll(/detail-rows__name">([^<]+)<[\s\S]*?detail-rows__value">([^<]+)</g)
    ).map((m) => decodeHtmlEntities(m[1]).trim() + " " + decodeHtmlEntities(m[2]).trim());
    if (rows.length) languageRequirement = rows.join("; ");
  }

  // --- Views / applications live in the main column, not the aside ----------
  const statsMatch = htmlToPlainText(html).match(/(\d+)\s*переглядів[^\d]{0,10}(\d+)\s*відгуків/i);

  // --- Sidebar facts -------------------------------------------------------
  const asideMatch = html.match(/<aside[^>]*>([\s\S]*?)<\/aside>/i);
  const asideHtml = asideMatch ? asideMatch[1] : "";
  const sidebar = parseDjinniSidebar(asideHtml);

  // --- Requirements text ---------------------------------------------------
  const requirementsText = requiredSkills
    ? `Необхідні навички: ${requiredSkills}`
    : extractRequirements(descriptionText);

  // --- Remote / location ---------------------------------------------------
  const remote =
    sidebar.location_type === "remote" ? true : sidebar.location_type === "office" ? false : null;

  return {
    source: "djinni",
    url,
    title,
    company,
    location: sidebar.countries || "",
    remote,
    compensation: null, // salary-fit hints are login-only; available via content script
    descriptionText,
    requirementsText,
    requiredSkills,
    languageRequirement,
    // Structured sidebar facts:
    location_type: sidebar.location_type || null,
    countries: sidebar.countries || null,
    experience_min_years: sidebar.experience_min_years != null ? sidebar.experience_min_years : null,
    english_level: sidebar.english_level || null,
    employment: sidebar.employment || null,
    domain: sidebar.domain || null,
    company_type: sidebar.company_type || null,
    has_test_task: sidebar.has_test_task || false,
    recruiter_activity: sidebar.recruiter_activity || null,
    views: statsMatch ? parseInt(statsMatch[1], 10) : sidebar.views ?? null,
    applications: statsMatch ? parseInt(statsMatch[2], 10) : sidebar.applications ?? null,
    questions: [],
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Parse the Djinni <aside> HTML into structured facts.
 * Based on observed Djinni sidebar patterns (2026-10-21/22).
 */
function parseDjinniSidebar(asideHtml) {
  if (!asideHtml) return {};
  const text = htmlToPlainText(asideHtml);
  const lines = text
    .split("\n")
    .map((l) => l.replace(/^[•\-\s]+/, "").trim())
    .filter((l) => l.length > 0);

  const result = {};
  let countriesCandidate = null;

  // "Виключно від 5 років досвіду" / "від 3 до 5 років": match across line breaks.
  const expMatch = text.match(/(?:від|from)\s+(\d+)\s+(?:рок|рік|рр|год|year)/i);
  if (expMatch) result.experience_min_years = parseInt(expMatch[1], 10);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Experience years are parsed before the loop (Djinni splits "Виключно / від / 5 років досвіду" across lines).
    if (/без досвіду|no experience/i.test(line) && result.experience_min_years == null) {
      result.experience_min_years = 0;
      continue;
    }

    // Location type
    if (/тільки\s+віддалено|only\s+remote/i.test(line)) {
      result.location_type = "remote";
      continue;
    }
    if (/тільки\s+в\s+офіс|only\s+office|onsite/i.test(line)) {
      result.location_type = "office";
      continue;
    }
    if (/гібрид|hybrid/i.test(line)) {
      result.location_type = "hybrid";
      continue;
    }

    // Countries label: the text BEFORE this line is the country/region
    if (/Країни, де розглядаємо кандидатів/i.test(line)) {
      if (countriesCandidate) result.countries = countriesCandidate;
      countriesCandidate = null;
      continue;
    }

    // English level: "Англійська B2 – Вище середнього"
    const englishMatch = line.match(/Англійська\s+([\w\d]+\s*[–\-]\s*.+?)$/i);
    if (englishMatch) {
      result.english_level = englishMatch[1].trim();
      continue;
    }

    // Employment: "Зайнятість: Fulltime"
    const employmentMatch = line.match(/Зайнятість:\s*(.+)/i);
    if (employmentMatch) {
      result.employment = employmentMatch[1].trim();
      continue;
    }

    // Domain: "Домен: HRTech"
    const domainMatch = line.match(/Домен:\s*(.+)/i);
    if (domainMatch) {
      result.domain = domainMatch[1].trim();
      continue;
    }

    // Company type
    if (/продуктова\s+компанія/i.test(line)) { result.company_type = "product"; continue; }
    if (/стартап/i.test(line)) { result.company_type = "startup"; continue; }
    if (/аутсорс/i.test(line)) { result.company_type = "outsource"; continue; }
    if (/аутстаф/i.test(line)) { result.company_type = "outstaffing"; continue; }

    // Test task
    if (/є тестове завдання|has test task/i.test(line)) {
      result.has_test_task = true;
      continue;
    }

    // Recruiter activity: "Активність рекрутера: Висока"
    const recruiterMatch = line.match(/Активність рекрутера:\s*(.+)/i);
    if (recruiterMatch) {
      result.recruiter_activity = recruiterMatch[1].trim();
      continue;
    }

    // Response lag: "Відповідали N тижнів тому"
    if (/відповідали/i.test(line)) {
      result.response_lag = line.trim();
      continue;
    }

    // Views and applications: "389 переглядів · 217 відгуків"
    const statsMatch = line.match(/(\d+)\s+переглядів[^·•]*[·•]\s*(\d+)\s+відгуків/i);
    if (statsMatch) {
      result.views = parseInt(statsMatch[1], 10);
      result.applications = parseInt(statsMatch[2], 10);
      continue;
    }

    // Track potential countries candidate (the line that precedes the "Країни, де розглядаємо" label)
    // Skip obvious non-country lines
    if (
      !/Тільки|Виключно|Зайнятість|Домен|Стартап|Продуктова|Відповідали|Активність|Англійська|Fulltime|Full-time|Part-time|Гібрид|офіс|Відгукнутися|переглядів/i.test(
        line
      ) &&
      line.length < 80
    ) {
      countriesCandidate = line.trim();
    }
  }

  return result;
}

/** Strip aside/nav/header/footer from Djinni HTML for main-content extraction. */
function extractDjinniMainContent(html) {
  let content = html;
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch) content = mainMatch[1];
  content = content.replace(/<aside[^>]*>[\s\S]*?<\/aside>/gi, "");
  return content;
}

/**
 * Detects an anti-bot interstitial (Cloudflare "Just a moment..." / "Attention Required!") instead of the real page.
 * Only challenge-page markers count: normal pages also load Cloudflare scripts (challenge-platform), so those do not.
 */
function isBotChallengeHtml(html) {
  if (!html || typeof html !== "string") return false;
  return /<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)\s*<\/title>/i.test(html) || html.includes("window._cf_chl_opt");
}

function botChallengeError(url) {
  const err = new Error(
    `Bot challenge (Cloudflare) at ${url}: the page cannot be read over plain HTTP, so no posting text was extracted. ` +
      "Open it in the user's Chrome with open_job_url and read it there (get_active_job_form); do not draft answers from this result."
  );
  err.code = "BOT_CHALLENGE";
  return err;
}

async function fetchGenericPosting(parsedUrl, fetchImpl, { preloadedHtml } = {}) {
  let html = preloadedHtml;

  if (!html) {
    const res = await fetchWithTimeout(parsedUrl.href, fetchImpl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });

    if (!res.ok) {
      const body = typeof res.text === "function" ? await res.text().catch(() => "") : "";
      if (isBotChallengeHtml(body)) throw botChallengeError(parsedUrl.href);
      throw new Error(`Generic fetch error: HTTP ${res.status} ${res.statusText}`);
    }

    html = await res.text();
  }

  if (isBotChallengeHtml(html)) throw botChallengeError(parsedUrl.href);

  // 1. Try JSON-LD JobPosting
  const jsonLdRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let jobPosting = null;

  while ((match = jsonLdRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) {
        jobPosting = parsed.find((item) => item["@type"] === "JobPosting" || item.type === "JobPosting");
      } else if (Array.isArray(parsed["@graph"])) {
        jobPosting = parsed["@graph"].find((item) => item["@type"] === "JobPosting" || item.type === "JobPosting");
      } else if (parsed["@type"] === "JobPosting" || parsed.type === "JobPosting") {
        jobPosting = parsed;
      }
      if (jobPosting) break;
    } catch {}
  }

  if (jobPosting) {
    const title = jobPosting.title || jobPosting.name || "";
    let company = "";
    if (typeof jobPosting.hiringOrganization === "string") {
      company = jobPosting.hiringOrganization;
    } else if (jobPosting.hiringOrganization?.name) {
      company = jobPosting.hiringOrganization.name;
    }

    let location = "";
    if (jobPosting.jobLocation) {
      const loc = jobPosting.jobLocation;
      if (typeof loc === "string") {
        location = loc;
      } else if (loc.address) {
        const addr = loc.address;
        location = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ");
      } else if (loc.name) {
        location = loc.name;
      }
    }

    const remote =
      jobPosting.jobLocationType === "TELECOMMUTE" ||
      /remote|telecommute/i.test(JSON.stringify(jobPosting.jobLocation || {}))
        ? true
        : null;

    let compensation = null;
    const baseSal = jobPosting.baseSalary || jobPosting.estimatedSalary;
    if (baseSal) {
      const val = baseSal.value;
      if (typeof val === "object" && val !== null) {
        compensation = `${val.minValue || ""} - ${val.maxValue || ""} ${baseSal.currency || ""}`.trim();
      } else if (val != null) {
        compensation = `${val} ${baseSal.currency || ""}`.trim();
      }
    }

    const descriptionText = htmlToPlainText(jobPosting.description || "");
    const requirementsText =
      (jobPosting.experienceRequirements ? htmlToPlainText(jobPosting.experienceRequirements) : null) ||
      (jobPosting.qualifications ? htmlToPlainText(jobPosting.qualifications) : null) ||
      extractRequirements(descriptionText);

    return {
      source: "generic",
      url: parsedUrl.href,
      title,
      company,
      location,
      remote,
      compensation,
      descriptionText,
      requirementsText,
      questions: [],
      fetchedAt: new Date().toISOString()
    };
  }

  // DOU's company and location are in the vacancy markup, not og:site_name.
  if (isDouHost(parsedUrl)) {
    const titleMatch = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const companyMatch = html.match(/<div\b[^>]*class=["'][^"']*\bl-n\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i);
    const locationMatch = html.match(/<span\b[^>]*class=["'][^"']*\bplace\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const sectionStart = /<div\b[^>]*class=["'][^"']*\bvacancy-section\b[^"']*["'][^>]*>/i.exec(html);
    if (titleMatch && sectionStart) {
      const start = sectionStart.index + sectionStart[0].length;
      const divs = /<\/?div\b[^>]*>/gi;
      divs.lastIndex = start;
      let depth = 1, tag;
      while ((tag = divs.exec(html))) {
        depth += /^<\//.test(tag[0]) ? -1 : 1;
        if (depth === 0) break;
      }
      if (tag) {
        const descriptionText = htmlToPlainText(html.slice(start, tag.index));
        const location = locationMatch ? htmlToPlainText(locationMatch[1]) : "";
        return { source: "dou", url: parsedUrl.href, title: htmlToPlainText(titleMatch[1]),
          company: companyMatch ? htmlToPlainText(companyMatch[1]) : "", location,
          remote: /(?:віддалено|remote)/i.test(location) ? true : null,
          compensation: null, descriptionText, requirementsText: extractRequirements(descriptionText),
          questions: [], fetchedAt: new Date().toISOString() };
      }
    }
  }

  // 2. Fallback to HTML heuristic extraction
  const ogTitleMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = ogTitleMatch
    ? decodeHtmlEntities(ogTitleMatch[1])
    : titleMatch
    ? decodeHtmlEntities(titleMatch[1].trim())
    : h1Match
    ? htmlToPlainText(h1Match[1])
    : "";

  const ogSiteMatch = html.match(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i);
  const company = ogSiteMatch ? decodeHtmlEntities(ogSiteMatch[1]) : parsedUrl.hostname;

  let bodyContent = html;
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  if (articleMatch) {
    bodyContent = articleMatch[1];
  } else if (mainMatch) {
    bodyContent = mainMatch[1];
  }

  const descriptionText = htmlToPlainText(bodyContent);
  const requirementsText = extractRequirements(descriptionText);
  const remote = /remote/i.test(descriptionText.slice(0, 1000)) ? true : null;

  return {
    source: "generic",
    url: parsedUrl.href,
    title,
    company,
    location: "",
    remote,
    compensation: null,
    descriptionText,
    requirementsText,
    questions: [],
    fetchedAt: new Date().toISOString()
  };
}

async function getJobPosting(url, { fetchImpl = fetch, summary = false } = {}) {
  const parsed = validateUrl(url);

  if (isPrivateHost(parsed.hostname)) {
    throw new Error(`Refused: private IP or disallowed host "${parsed.hostname}"`);
  }

  let finalUrl = parsed.href;
  let resolvedFrom = undefined;
  let resolved = undefined;
  let preloadedHtml = undefined;

  const isAgg = isAggregatorHost(parsed);
  const isDou = isDouHost(parsed);
  const initialAdapter = detectAdapter(parsed);

  if (isAgg || isDou || initialAdapter === "generic") {
    const resolution = await resolveApplyUrl(url, { fetchImpl });
    resolvedFrom = resolution.resolvedFrom;
    resolved = resolution.resolved;
    finalUrl = resolution.url;
    preloadedHtml = resolution.html;
  }

  const finalParsed = validateUrl(finalUrl);
  if (isPrivateHost(finalParsed.hostname)) {
    throw new Error(`Refused: private IP or disallowed host "${finalParsed.hostname}"`);
  }

  const adapter = detectAdapter(finalParsed);

  let posting;
  switch (adapter) {
    case "ashby":
      posting = await fetchAshbyPosting(finalParsed, fetchImpl);
      break;
    case "greenhouse":
      posting = await fetchGreenhousePosting(finalParsed, fetchImpl);
      break;
    case "lever":
      posting = await fetchLeverPosting(finalParsed, fetchImpl);
      break;
    case "workable":
      posting = await fetchWorkablePosting(finalParsed, fetchImpl);
      break;
    case "djinni":
      posting = await fetchDjinniPosting(finalParsed, fetchImpl);
      break;
    case "himalayas":
      posting = await fetchHimalayasPosting(finalParsed, fetchImpl);
      break;
    default:
      posting = await fetchGenericPosting(finalParsed, fetchImpl, { preloadedHtml });
      break;
  }

  if (resolvedFrom !== undefined && (isAgg || isDou || resolved)) {
    posting.resolvedFrom = resolvedFrom;
    posting.resolved = resolved;
    posting.url = finalUrl;
  }

  if (summary) {
    return {
      source: posting.source,
      url: posting.url,
      ...(posting.resolvedFrom !== undefined ? { resolvedFrom: posting.resolvedFrom, resolved: posting.resolved } : {}),
      title: posting.title,
      company: posting.company,
      location: posting.location,
      remote: posting.remote,
      compensation: posting.compensation,
      geoHints: extractGeoHints(posting.descriptionText),
      requirementsText: posting.requirementsText ? posting.requirementsText.slice(0, 2500) : null,
      questions: posting.questions
    };
  }

  return posting;
}

module.exports = {
  getJobPosting,
  resolveApplyUrl,
  extractGeoHints,
  findOutboundAtsLink,
  isPrivateHost,
  isAggregatorHost,
  isDouHost,
  isDjinniHost,
  isKnownAtsHost,
  decodeHtmlEntities,
  htmlToPlainText,
  extractRequirements,
  detectAdapter,
  validateUrl,
  parseDjinniHtml,
  parseDjinniSidebar,
  isBotChallengeHtml
};
