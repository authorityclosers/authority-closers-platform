/*! Sales X-Ray website line (sx.js), v1.
 *
 * Paste once into the site's <head>:
 *   <script src="https://app.salesxray.in/sx.js" data-key="sxw_..." async></script>
 *
 * What it does, and nothing else:
 * - Says hello once per page: the page's address, title and how many lead forms it has.
 *   No visitor id, no cookie of its own.
 * - When a visitor sends a lead form (one with a phone or email field), sends its answers
 *   to Sales X-Ray with where the visit came from: UTM tags, ad click ids (gclid, gbraid,
 *   wbraid, fbclid, msclkid, ttclid, li_fat_id), Google's campaign number
 *   (gad_campaignid) and Meta's own _fbc/_fbp cookies. The form itself goes on as before.
 * - Never sends passwords, card, OTP or identity-number fields, hidden fields or files.
 *
 * - Only if the site's owner entered them in Sales XRay for this site: starts their own
 *   Meta pixel, Google Analytics or Google Ads tag by its ID, unless the page already has
 *   one, and tells it "a lead was sent" with a random id. Never who the lead is; nothing
 *   starts on a page whose address holds a phone or email.
 * - Says which Meta pixel runs here. A visitor's no to ads goes with the lead: then no
 *   ad platform hears of it.
 *
 * Options on the script tag: data-forms="marked" takes only forms marked data-sx.
 * data-consent="wait" starts no tracking code until window.sx("consent", true). To call it
 * before this file has loaded, put this first:
 *   window.sx=window.sx||Object.assign(function(){sx.q.push(arguments)},{q:[]})
 * A form or area marked data-sx-off is never read. For a form that isn't a <form>, call
 * window.sx("lead", { name: "...", phone: "...", email: "..." }) when it is sent.
 *
 * The same for their Google Tag Manager container, Microsoft Clarity and LinkedIn. Tag
 * Manager starts first and hears {event: "sales_xray_lead", event_id: "..."}; a tag it
 * carries is not started again. For "Test my tags" the line says which of these tags run
 * on the page (kind and public ID, never the visitor), a few times a day per browser.
 *
 * Add ?sx_check=1 to a page's address to see "connected" on the page; ?sx_debug=1 logs.
 */
(function () {
  "use strict";
  var w = window;
  var d = document;
  if (w.__salesXray) return; // the line pasted twice
  var me =
    d.currentScript || d.querySelector('script[data-key][src*="/sx.js"]');
  if (!me) return;
  var KEY = me.getAttribute("data-key") || "";
  var API;
  try {
    API = new URL(me.src, location.href).origin + "/v1/lead-desk/site/";
  } catch {
    return;
  }
  var VERSION = "1";
  var MARKED = me.getAttribute("data-forms") === "marked";
  var DAY = 86400000;
  var KEEP = 90 * DAY;
  var started = Date.now();
  var touches = 0;
  var query = new URLSearchParams(location.search);
  var DEBUG = query.has("sx_debug");
  var CHECK = query.has("sx_check");
  w.__salesXray = { version: VERSION };

  function log() {
    if (DEBUG && w.console) {
      var args = Array.prototype.slice.call(arguments);
      args.unshift("[Sales XRay]");
      console.info.apply(console, args);
    }
  }

  function store(name, value) {
    try {
      if (value === undefined)
        return JSON.parse(localStorage.getItem(name) || "null");
      if (value === null) localStorage.removeItem(name);
      else localStorage.setItem(name, JSON.stringify(value));
    } catch {
      /* private mode, blocked storage: nothing kept */
    }
    return null;
  }

  function cookie(name) {
    var match = d.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null; // a malformed cookie: as if it weren't there
    }
  }

  /* ---------- where the visit came from ---------- */

  var TAGS = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "gad_campaignid",
  ];
  var CLICKS = [
    "gclid",
    "gbraid",
    "wbraid",
    "fbclid",
    "msclkid",
    "ttclid",
    "li_fat_id",
  ];

  function page() {
    return (location.origin + location.pathname).slice(0, 500);
  }

  function hostOf(address) {
    try {
      return new URL(address).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  }

  function thisVisit() {
    var touch = {};
    var found = false;
    TAGS.concat(CLICKS).forEach(function (name) {
      var value = query.get(name);
      if (value) {
        touch[name] = value.slice(0, 500);
        found = true;
      }
    });
    var referrer = d.referrer;
    if (referrer && hostOf(referrer) !== hostOf(location.href)) {
      touch.referrer = referrer.split(/[?#]/)[0].slice(0, 500);
      found = true;
    }
    if (!found) return null;
    if (touch.fbclid && !cookie("_fbc")) {
      touch.fbc = "fb.1." + Date.now() + "." + touch.fbclid;
    }
    touch.landing_url = page();
    touch.at = Date.now();
    return touch;
  }

  function attribution() {
    var saved = store("sx_a") || {};
    var now = Date.now();
    if (saved.first && now - saved.first.at > KEEP) saved.first = null;
    if (saved.last && now - saved.last.at > KEEP) saved.last = null;
    var visit = thisVisit();
    if (visit) {
      saved.last = visit;
      if (!saved.first) saved.first = visit;
      store("sx_a", saved);
    }
    return saved;
  }

  var visitTags = attribution();

  function tagsNow() {
    var last = {};
    var source = visitTags.last || {};
    Object.keys(source).forEach(function (name) {
      last[name] = source[name];
    });
    var fbc = cookie("_fbc");
    var fbp = cookie("_fbp");
    if (fbc) last.fbc = fbc;
    if (fbp) last.fbp = fbp;
    var gcl = cookie("_gcl_aw");
    if (gcl && !last.gclid) last.gclid = gcl.split(".").slice(2).join(".");
    return { last: last, first: visitTags.first || null };
  }

  /* ---------- the owner's own tracking codes, by ID ---------- */

  var SHAPES = {
    meta: /^[1-9]\d{12,16}$/,
    ga4: /^G-[A-Z0-9]{6,14}$/,
    ads: /^AW-\d{8,12}$/,
    label: /^[\w-]{8,40}$/,
    gtm: /^GTM-[A-Z0-9]{4,12}$/,
    clarity: /^[a-z0-9]{6,32}$/,
    linkedin: /^[1-9]\d{3,9}$/,
    liconv: /^[1-9]\d{3,11}$/,
  };
  var tags = {}; // what hello answered: nothing at all until the owner enters an ID
  var on = {}; // per code: "ours" (started here), "own" (the page has one), "waits", "hides"
  var consent = me.getAttribute("data-consent") !== "wait";

  function layer() {
    return Array.isArray(w.dataLayer) ? w.dataLayer : [];
  }

  // Google's consent mode, as the page's own banner set it. A "denied" for some regions
  // only is Google's to judge (its tag knows the region); Meta's pixel waits for a yes.
  function refused(name, strict) {
    var state = "";
    var somewhere = false;
    layer().forEach(function (said) {
      if (!said || said[0] !== "consent" || !said[2] || !said[2][name]) return;
      if (said[1] === "default" && said[2].region) {
        if (said[2][name] === "denied") somewhere = true;
        return;
      }
      state = said[2][name];
      if (said[1] === "update") somewhere = false;
    });
    return state === "denied" || (strict && somewhere);
  }

  function hasGoogle(prefix) {
    var names = [prefix, "GT-"]; // GT- is Google's tag for several products at once
    return names.some(function (start) {
      return (
        d.querySelector('script[src*="/gtag/js?id=' + start + '"]') ||
        Object.keys(w.google_tag_manager || {}).some(function (name) {
          return name.indexOf(start) === 0;
        }) ||
        layer().some(function (said) {
          return (
            said && said[0] === "config" && String(said[1]).indexOf(start) === 0
          );
        })
      );
    });
  }

  // A plain form can leave its answers in the next page's address, and a tag reports both
  // the address and the one before it. Where one holds a phone or email, nothing starts.
  function personal() {
    return [location.href, d.referrer].some(function (address) {
      var held = false;
      try {
        new URL(address).searchParams.forEach(function (value, name) {
          if (
            /[^\s@]+@[^\s@]+\.[a-z]{2}/i.test(value) ||
            (/phone|mobile|whats|contact|(^|[^a-z])(tel|mob|cell)([^a-z]|$)/i.test(
              name,
            ) &&
              /^\+?[\d\s().-]{8,20}$/.test(value))
          )
            held = true;
        });
      } catch {
        /* no referrer */
      }
      return held;
    });
  }

  function load(src) {
    var script = d.createElement("script");
    script.async = true;
    script.src = src;
    d.head.appendChild(script);
    return script;
  }

  function gtag() {
    w.dataLayer = w.dataLayer || [];
    w.dataLayer.push(arguments);
  }

  function startMeta() {
    if (w.fbq || w._fbq || d.querySelector('script[src*="/fbevents.js"]'))
      return "own";
    // First, so a page that refuses it is left without half a pixel.
    load("https://connect.facebook.net/en_US/fbevents.js");
    var fbq = (w.fbq = function () {
      if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
      else fbq.queue.push(arguments);
    });
    w._fbq = fbq;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    fbq("init", tags.meta); // no name, phone or email with it
    fbq("trackSingle", tags.meta, "PageView");
    return "ours";
  }

  function startGoogle(name, prefix) {
    if (hasGoogle(prefix)) return "own";
    if (on.ga4 !== "ours" && on.ads !== "ours") {
      load("https://www.googletagmanager.com/gtag/js?id=" + tags[name]);
      gtag("js", new Date());
    }
    gtag("config", tags[name]);
    return "ours";
  }

  /* Google Tag Manager, Microsoft Clarity and LinkedIn */

  function keyOf(prefix) {
    return Object.keys(w.google_tag_manager || {}).filter(function (name) {
      return name.indexOf(prefix) === 0;
    })[0];
  }

  // Tag Manager can carry any tag, so it starts only where nothing is refused.
  function managerRefused() {
    return refused("ad_storage", true) || refused("analytics_storage", true);
  }

  // The tags inside a container start a moment after it: ours wait for that, and then see
  // that the page has its own.
  var settling = false;

  function startGtm() {
    if (keyOf("GTM-") || d.querySelector('script[src*="/gtm.js?id=GTM-"]'))
      return "own";
    var script = load("https://www.googletagmanager.com/gtm.js?id=" + tags.gtm);
    w.dataLayer = w.dataLayer || [];
    w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    settling = true;
    var settled = function (ms) {
      setTimeout(function () {
        if (!settling) return;
        settling = false;
        startTags();
      }, ms);
    };
    script.addEventListener("load", function () {
      settled(1500);
    });
    script.addEventListener("error", function () {
      settled(0);
    });
    settled(5000); // it never answered: the others don't wait for it
    return "ours";
  }

  var standIn = null; // Clarity's own file puts its function in this one's place

  function startClarity() {
    if (w.clarity || d.querySelector('script[src*="clarity.ms/tag/"]'))
      return "own";
    load("https://www.clarity.ms/tag/" + tags.clarity);
    var clarity =
      (standIn =
      w.clarity =
        function () {
          (clarity.q = clarity.q || []).push(arguments);
        });
    return "ours";
  }

  function startLinkedin() {
    if (
      w.lintrk ||
      w._linkedin_partner_id ||
      d.querySelector('script[src*="/insight.min.js"]')
    )
      return "own";
    load("https://snap.licdn.com/li.lms-analytics/insight.min.js");
    w._linkedin_partner_id = tags.linkedin;
    w._linkedin_data_partner_ids = [tags.linkedin];
    var lintrk = (w.lintrk = function (what, about) {
      lintrk.q.push([what, about]);
    });
    lintrk.q = [];
    return "ours";
  }

  function start(name, storage, begin) {
    if (!tags[name] || on[name] === "ours" || on[name] === "own") return;
    on[name] = personal()
      ? "hides"
      : !consent ||
          (name === "gtm"
            ? managerRefused()
            : refused(storage, name === "meta" || name === "linkedin"))
        ? "waits"
        : begin();
  }

  // Whether the page's own pixel tells Meta of leads, or only of visits (most do): the
  // browser's list of what it loaded says so.
  var ownLead = false;
  try {
    new PerformanceObserver(function (list) {
      if (ownLead) return;
      ownLead = list.getEntries().some(function (entry) {
        return /facebook\.com\/(tr|privacy_sandbox)\b.*[?&]ev=Lead(&|$)/.test(
          entry.name,
        );
      });
      if (ownLead && on.meta !== "ours") tellSoon();
    }).observe({ type: "resource", buffered: true });
  } catch {
    /* an old browser: not known */
  }

  // Heard at the call too: a page left right after it lists nothing.
  function watchOwn() {
    var fbq = w.fbq;
    var call = fbq && fbq.callMethod;
    if (!call || call.sx || on.meta === "ours") return;
    var heard = function (what, name, third) {
      try {
        if (/^track(Single)?$/.test(what) && [name, third].includes("Lead")) {
          ownLead = true;
          tell();
        }
      } catch (e) {
        log("tags", e);
      }
      return call.apply(this, arguments);
    };
    heard.sx = true;
    fbq.callMethod = heard;
  }

  // "ours" once Meta's file runs; a blocker leaves "blocked".
  function pixelNow() {
    watchOwn();
    var runs = w.fbq && w.fbq.callMethod;
    var state =
      on.meta === "ours" && !runs ? "blocked" : on.meta || (runs && "own");
    if (!state) return null;
    var news = { s: state };
    try {
      var id = String(w.fbq.getState().pixels[0].id);
      if (state === "own" && SHAPES.meta.test(id)) news.id = id;
    } catch {
      /* unknown */
    }
    if (state === "own" && ownLead) news.l = 1;
    return news;
  }

  function tell() {
    var news = pixelNow();
    // The same news again: after six hours.
    var now = JSON.stringify([news, Math.floor((Date.now() / DAY) * 4)]);
    if (!news || (!CHECK && store("sx_p") === now)) return;
    store("sx_p", now);
    post("hello", { k: KEY, v: VERSION, u: page(), px: news });
  }

  var tellSoon = soon(tell, 4000);

  var listening = false;

  function startTags() {
    try {
      start("gtm", null, startGtm);
      tellTagsSoon();
      if (settling) return; // again once the container has started its tags
      start("clarity", "analytics_storage", startClarity);
      start("linkedin", "ad_storage", startLinkedin);
      start("meta", "ad_storage", startMeta);
      start("ga4", "analytics_storage", function () {
        return startGoogle("ga4", "G-");
      });
      start("ads", "ad_storage", function () {
        return startGoogle("ads", "AW-");
      });
      var waits = Object.keys(on).some(function (name) {
        return on[name] === "waits";
      });
      if (waits && !listening) {
        // The answer to a consent banner is a click: look again just after one.
        listening = true;
        d.addEventListener("click", soon(startTags, 500), true);
      }
      log("tags", on);
      tellLate();
      tellSoon();
    } catch (e) {
      log("tags", e);
    }
  }

  function takeTags(given) {
    Object.keys(SHAPES).forEach(function (name) {
      var id = given && given[name];
      if (!tags[name] && typeof id === "string" && SHAPES[name].test(id))
        tags[name] = id;
    });
    startTags();
  }

  var welcome = false; // hello was answered, and the site is not paused or removed
  var told = null; // the last event, for a browser that keeps nothing

  function tellAds(id) {
    var heard = [];
    var ads = !refused("ad_storage", true);
    if (on.meta === "ours" && ads) {
      w.fbq("trackSingle", tags.meta, "Lead", {}, { eventID: id });
      heard.push("meta");
    }
    if (on.ga4 === "ours") {
      gtag("event", "generate_lead", { send_to: tags.ga4, event_id: id });
      heard.push("ga4");
    }
    if (on.ads === "ours" && tags.label) {
      gtag("event", "conversion", {
        send_to: tags.ads + "/" + tags.label,
        transaction_id: id,
      });
      heard.push("ads");
    }
    if (on.linkedin === "ours" && tags.liconv && ads) {
      w.lintrk("track", { conversion_id: Number(tags.liconv), event_id: id });
      heard.push("linkedin");
    }
    return heard;
  }

  // Sent while Tag Manager was starting: our tags hear of it once they run, here or on the
  // next page.
  var kept = null;
  var lateHeard = [];

  function keepLate(list) {
    kept = list;
    store("sx_l", list);
  }

  function tellLate() {
    if (on.gtm !== "ours" && on.gtm !== "own") return;
    (store("sx_l") || kept || []).forEach(function (one) {
      if (Date.now() - one.at < 1800000) lateHeard = tellAds(one.id);
    });
    keepLate(null);
  }

  // One lead, one event: the same person again within half an hour keeps the first id.
  function leadEvent(fields) {
    var manager = (on.gtm === "ours" || on.gtm === "own") && !managerRefused();
    if (
      !consent ||
      (!manager &&
        on.meta !== "ours" &&
        on.ga4 !== "ours" &&
        on.ads !== "ours" &&
        on.linkedin !== "ours")
    )
      return null;
    var who = 5381;
    var contact = fields.filter(function (field) {
      return field.r === "phone" || field.r === "email";
    });
    (contact.length ? contact : fields)
      .map(function (field) {
        return field.v.toLowerCase().replace(/[\s().-]/g, "");
      })
      .join("|")
      .split("")
      .forEach(function (letter) {
        who = ((who * 33) ^ letter.charCodeAt(0)) >>> 0;
      });
    var last = store("sx_e") || told;
    if (last && last.w === who && Date.now() - last.at < 1800000)
      return last.id;
    var id =
      w.crypto && w.crypto.randomUUID
        ? w.crypto.randomUUID()
        : (Math.random().toString(16) + Math.random().toString(16)).replace(
            /[^a-f0-9]/g,
            "",
          ) + Date.now().toString(16);
    told = { w: who, at: Date.now(), id: id };
    store("sx_e", told);
    var heard = tellAds(id);
    // A name of our own: a rule the container already has for another event stays as it is.
    if (manager) {
      (w.dataLayer = w.dataLayer || []).push({
        event: "sales_xray_lead",
        event_id: id,
      });
      heard.unshift("gtm");
    }
    if (settling)
      keepLate((store("sx_l") || kept || []).concat([{ id: id, at: told.at }]));
    try {
      if (heard.length) tellTags(heard);
    } catch (e) {
      log("tags", e);
    }
    return id;
  }

  /* ---------- which tags run here, for "Test my tags" ---------- */

  // The platform's own file has run, whoever put it on the page: its ID, or true where the
  // file doesn't say. A stand-in that only collects calls is no proof.
  function google(name, prefix) {
    // The owner's own ID first: a page can run several.
    if (tags[name] && (w.google_tag_manager || {})[tags[name]])
      return tags[name];
    if (on[name] === "ours") return null;
    // "GT-", one Google tag for several products, runs under that name only.
    return keyOf(prefix) || (on[name] && keyOf("GT-") ? true : null);
  }

  var RUNS = {
    gtm: function () {
      return google("gtm", "GTM-");
    },
    meta: function () {
      if (!w.fbq || !w.fbq.callMethod) return null;
      if (on.meta === "ours") return tags.meta;
      try {
        var ids = w.fbq.getState().pixels.map(function (pixel) {
          return String(pixel.id);
        });
        return ids.indexOf(tags.meta) < 0 ? ids[0] : tags.meta;
      } catch {
        return true;
      }
    },
    ga4: function () {
      return google("ga4", "G-");
    },
    ads: function () {
      return google("ads", "AW-");
    },
    clarity: function () {
      // Stopped again (a no, or a call that failed), it has no version left, but it ran.
      if (!w.clarity || !(w.clarity.v || (standIn && w.clarity !== standIn)))
        return null;
      var script = d.querySelector('script[src*="clarity.ms/tag/"]');
      var name = script && /\/tag\/([a-z0-9]+)/.exec(script.src);
      return name ? name[1] : true;
    },
    linkedin: function () {
      return w._already_called_lintrk
        ? String(w._linkedin_partner_id || "") || true
        : null;
    },
  };

  var patient = false; // a slow line got its time: a file missing now isn't coming

  function tagNews() {
    var news = {};
    Object.keys(RUNS).forEach(function (name) {
      var id = RUNS[name]();
      var state = on[name];
      if (id) state = state === "ours" ? "ours" : "own";
      else if (state === "ours" || state === "own") state = "blocked";
      if (!state || state === "hides" || (state === "blocked" && !patient))
        return;
      news[name] = { s: state };
      if (typeof id === "string" && SHAPES[name].test(id)) news[name].id = id;
    });
    // The same container put in twice counts everything twice.
    if (
      news.gtm &&
      news.gtm.id &&
      d.querySelectorAll('script[src*="/gtm.js?id=' + news.gtm.id + '"]')
        .length > 1
    )
      news.gtm.x = 2;
    return news;
  }

  // ``heard``: the tags just told of a lead. Without it the same news waits six hours.
  function tellTags(heard) {
    if (!welcome || personal()) return;
    var news = tagNews();
    if (!patient) {
      // Look once more a little later, in case one was still on its way.
      setTimeout(function () {
        patient = true;
        tellTagsSoon();
      }, 10000);
    }
    if (!Object.keys(news).length) return;
    var said = JSON.stringify(news);
    var last = store("sx_t");
    if (
      !heard &&
      !CHECK &&
      last &&
      last.s === said &&
      Date.now() - last.at < DAY / 4
    )
      return;
    store("sx_t", { s: said, at: Date.now() });
    var body = { k: KEY, v: VERSION, u: page(), tg: news };
    if (heard) {
      // Told and running: a tag whose file never came heard nothing.
      body.ev = heard.filter(function (name) {
        return news[name] && news[name].s !== "blocked";
      });
    }
    if (CHECK) body.c = 1;
    post("tags", body);
  }

  var tellTagsSoon = soon(function () {
    try {
      var heard = lateHeard;
      lateHeard = [];
      tellTags(heard.length ? heard : null);
    } catch (e) {
      log("tags", e);
    }
  }, 5000);

  function tagWords() {
    var names = {
      meta: "Meta Pixel",
      ga4: "Google Analytics",
      ads: "Google Ads",
      gtm: "Tag Manager",
      clarity: "Clarity",
      linkedin: "LinkedIn",
    };
    var states = {
      ours: " is on.",
      own: ": this page has its own, so ours stays off.",
      waits: " waits for the visitor's consent.",
      hides: ": off here, this address or the last holds a phone or email.",
    };
    return Object.keys(on)
      .map(function (name) {
        return " " + names[name] + states[on[name]];
      })
      .join("");
  }

  /* ---------- which builder the site is on ---------- */

  function platform() {
    var meta = d.querySelector('meta[name="generator"]');
    var generator = ((meta && meta.content) || "").toLowerCase();
    if (generator.indexOf("elementor") >= 0 || d.querySelector(".elementor"))
      return "elementor";
    if (
      generator.indexOf("wordpress") >= 0 ||
      d.querySelector('[src*="/wp-content/"]')
    )
      return "wordpress";
    if (generator.indexOf("webflow") >= 0 || w.Webflow) return "webflow";
    if (
      generator.indexOf("framer") >= 0 ||
      d.querySelector("[data-framer-hydrate-v2]")
    )
      return "framer";
    if (generator.indexOf("wix") >= 0) return "wix";
    if (generator.indexOf("squarespace") >= 0) return "squarespace";
    if (generator.indexOf("hubspot") >= 0) return "hubspot";
    if (w.Shopify) return "shopify";
    if (d.getElementById("__NEXT_DATA__") || w.next) return "nextjs";
    return "other";
  }

  /* ---------- reading a form ---------- */

  var SECRET =
    /pass|pwd|card|expiry|aadhaa?r|ifsc|account.?(no|number)|captcha|nonce|token|csrf|(^|[^a-z])(cvv|cvc|otp|pan|ssn|iban|upi)([^a-z]|$)/i;

  function words(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/[*:]+\s*$/, "")
      .trim();
  }

  function labelOf(el, index) {
    var text = "";
    if (el.labels && el.labels.length) text = words(el.labels[0].textContent);
    if (!text) text = words(el.getAttribute("aria-label"));
    if (!text && el.getAttribute("aria-labelledby")) {
      var named = d.getElementById(el.getAttribute("aria-labelledby"));
      if (named) text = words(named.textContent);
    }
    if (!text)
      text = words(el.getAttribute("placeholder")).replace(
        /^(enter\s+)?(your\s+)/i,
        "",
      );
    if (!text || text.length > 80) {
      var name = el.name || el.id || "";
      var inner = name.match(/\[([^[\]]+)\]$/);
      text = words((inner ? inner[1] : name).replace(/[_-]+/g, " "));
    }
    if (!text) text = "Field " + (index + 1);
    return text.charAt(0).toUpperCase() + text.slice(1, 80);
  }

  function roleOf(el, type, auto, label) {
    // A tick box is an answer ("Send me updates on WhatsApp"), never a phone or email.
    if (type === "checkbox" || type === "radio") return null;
    if (type === "email" || auto === "email") return "email";
    if (type === "tel" || auto.indexOf("tel") === 0) return "phone";
    if (auto === "name") return "name";
    if (auto === "given-name") return "first_name";
    if (auto === "family-name") return "last_name";
    if (auto === "organization") return "company";
    if (auto === "address-level2") return "city";
    var said = (
      el.name +
      " " +
      el.id +
      " " +
      label +
      " " +
      (el.placeholder || "")
    ).toLowerCase();
    if (/e-?mail/.test(said)) return "email";
    if (
      /phone|mobile|whats ?app|contact (no|number)|\bmob\b|\bcell\b/.test(said)
    )
      return "phone";
    if (/first.?name|\bfname\b|given/.test(said)) return "first_name";
    if (/last.?name|surname|\blname\b/.test(said)) return "last_name";
    if (/company|business|organi[sz]ation|\bfirm\b/.test(said))
      return "company";
    if (/\bcity\b|\btown\b/.test(said)) return "city";
    if (
      el.tagName === "TEXTAREA" ||
      /message|comment|query|enquiry|inquiry|requirement/.test(said)
    )
      return "message";
    if (/name/.test(said)) return "name";
    return null;
  }

  function isSearch(form) {
    if (form.getAttribute("role") === "search") return true;
    if (/search/i.test(form.getAttribute("action") || "")) return true;
    var inputs = form.querySelectorAll(
      "input:not([type=hidden]):not([type=submit])",
    );
    return (
      inputs.length === 1 && /^(q|s|search|query)$/i.test(inputs[0].name || "")
    );
  }

  // Hidden fields a form tool adds for itself, and the ad tags this line already sends.
  var PLUMBING =
    /^((utm|gad)_[a-z]+|gclid|gbraid|wbraid|fbclid|fbc|fbp|msclkid|ttclid|li_fat_id|form_id|post_id|page_id|queried_id|referr?er(_title)?|page_(url|title)|url|action|redirect.*|source_url)$|\[(id|author|post_id|token)\]$/i;

  function read(form) {
    var fields = [];
    var byLabel = {};
    var byAnswer = {};
    var contact = false;
    var secret = false;
    var trap = false;
    var elements = form.elements || [];
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var type = String(el.type || "").toLowerCase();
      var auto = String(el.getAttribute("autocomplete") || "").toLowerCase();
      if (!el.tagName || el.disabled || el.closest("[data-sx-off]")) continue;
      if (/^(submit|button|reset|image|file)$/.test(type)) continue;
      // A step-by-step form often keeps its answers in hidden fields: those count, the
      // tool's own (names starting "_", ids, nonces, tokens) don't.
      var hidden = type === "hidden";
      if (hidden && (!el.name || /^_/.test(el.name) || PLUMBING.test(el.name)))
        continue;
      if (type === "password" || /^cc-|one-time-code|password/.test(auto)) {
        secret = true;
        continue;
      }
      if ((type === "checkbox" || type === "radio") && !el.checked) continue;
      var value = "";
      if (el.tagName === "SELECT") {
        value = Array.prototype.filter
          .call(el.options, function (option) {
            return option.selected && option.value !== "";
          })
          .map(function (option) {
            return words(option.text);
          })
          .join(", ");
      } else {
        value = String(el.value || "").trim();
        // A ticked box with no value of its own says "on": send what it means.
        if (type === "checkbox" && value === "on") value = "Yes";
      }
      if (!value) continue;
      if (hidden && value.length > 100 && !/\s/.test(value)) continue; // a token
      // A field people can't reach (tab index -1, no autofill) that holds text: a bot's.
      if (
        !hidden &&
        el.tabIndex === -1 &&
        auto === "off" &&
        el.tagName === "INPUT"
      ) {
        trap = true;
        continue;
      }
      var label = labelOf(el, i);
      if (SECRET.test(el.name + " " + label)) continue;
      var role = roleOf(el, type, auto, label);
      // The same answer twice (a visible field and its hidden copy): once.
      if (role && byAnswer[role + "|" + value]) continue;
      if (role) byAnswer[role + "|" + value] = true;
      if (role === "phone" || role === "email") contact = true;
      if (
        byLabel[label] !== undefined &&
        (type === "checkbox" || type === "radio")
      ) {
        fields[byLabel[label]].v += ", " + value;
        continue;
      }
      byLabel[label] = fields.length;
      fields.push({ k: label, v: value.slice(0, 1000), r: role });
      if (fields.length >= 40) break;
    }
    if (!contact) {
      // A form with no marked phone or email still counts when an answer is one.
      contact = fields.some(function (field) {
        return /@/.test(field.v) || /^\+?[\d\s().-]{8,20}$/.test(field.v);
      });
    }
    return {
      fields: fields,
      lead: contact && !secret && !isSearch(form),
      trap: trap,
    };
  }

  function wanted(form) {
    if (!form || form.tagName !== "FORM" || form.closest("[data-sx-off]"))
      return false;
    return !MARKED || form.hasAttribute("data-sx");
  }

  function leadForms() {
    var count = 0;
    var forms = d.forms || [];
    for (var i = 0; i < forms.length; i++) {
      if (!wanted(forms[i]) || isSearch(forms[i])) continue;
      var inputs = forms[i].querySelectorAll("input");
      for (var j = 0; j < inputs.length; j++) {
        if (
          /^(email|tel)$/i.test(inputs[j].type) ||
          /phone|mail|mobile|whats/i.test(inputs[j].name || "")
        ) {
          count++;
          break;
        }
      }
    }
    return count;
  }

  /* ---------- sending ---------- */

  function post(path, body, done) {
    var text = JSON.stringify(body);
    if (w.fetch) {
      w.fetch(API + path, {
        method: "POST",
        body: text,
        keepalive: text.length < 60000,
        mode: "cors",
        credentials: "omit",
        headers: { "Content-Type": "text/plain" },
      })
        .then(function (response) {
          return response.json().then(
            function (answer) {
              if (done) done(response.status, answer);
            },
            function () {
              if (done) done(response.status, null);
            },
          );
        })
        .catch(function () {
          if (done) done(0, null);
        });
      return;
    }
    if (navigator.sendBeacon) {
      navigator.sendBeacon(
        API + path,
        new Blob([text], { type: "text/plain" }),
      );
      if (done) done(202, null);
    }
  }

  // A lead waits on this browser until Sales X-Ray has it: a send cut off by the page
  // closing, or by a moment when Sales X-Ray was being updated, goes again on the next page.
  function queue(change) {
    var waiting = (store("sx_q") || []).filter(function (item) {
      return Date.now() - item.at < DAY;
    });
    waiting = change(waiting).slice(-5);
    store("sx_q", waiting.length ? waiting : null);
  }

  function send(item) {
    post("lead", item.body, function (status) {
      log("lead", status, item.body);
      if (
        (status >= 200 && status < 300) ||
        (status >= 400 && status < 500 && status !== 408 && status !== 429)
      ) {
        queue(function (waiting) {
          return waiting.filter(function (other) {
            return other.id !== item.id;
          });
        });
      }
    });
  }

  var lastSent = { at: 0, text: "" };

  function sendLead(fields, formName, trap) {
    var text = JSON.stringify(fields);
    if (text === lastSent.text && Date.now() - lastSent.at < 10000) return; // one press, two hooks
    lastSent = { at: Date.now(), text: text };
    var now = Date.now();
    var event = null;
    try {
      // A bot's form is no lead: no event for it.
      if (trap !== true && navigator.webdriver !== true)
        event = leadEvent(fields);
    } catch (e) {
      log("event", e);
    }
    var item = {
      id: Math.random().toString(36).slice(2) + now.toString(36),
      at: now,
      body: {
        at: now,
        k: KEY,
        v: VERSION,
        u: page(),
        t: d.title.slice(0, 200),
        form: formName,
        fields: fields,
        a: tagsNow(),
        it: touches,
        ms: Date.now() - started,
        wd: navigator.webdriver === true,
        hp: trap === true,
        ua: navigator.userAgent.slice(0, 300),
        p: platform(),
      },
    };
    if (event) item.body.eid = event;
    item.body.px = pixelNow() || undefined;
    if (!consent || refused("ad_storage") || refused("ad_user_data"))
      item.body.cs = "no";
    queue(function (waiting) {
      return waiting.concat([item]);
    });
    send(item);
  }

  function capture(form) {
    if (!wanted(form)) return;
    if (!form.noValidate && form.checkValidity && !form.checkValidity()) return;
    var found = read(form);
    log("form", found);
    if (!found.lead || !found.fields.length) return;
    var name = words(
      form.getAttribute("name") ||
        form.getAttribute("aria-label") ||
        form.getAttribute("data-name") ||
        form.id ||
        "",
    ).slice(0, 120);
    sendLead(found.fields, name || null, found.trap);
  }

  d.addEventListener(
    "submit",
    function (event) {
      try {
        capture(event.target);
      } catch (e) {
        log("submit", e);
      }
    },
    true,
  );
  // form.submit() from a site's own script fires no submit event.
  try {
    var submit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {
      try {
        capture(this);
      } catch (e) {
        log("submit()", e);
      }
      return submit.apply(this, arguments);
    };
  } catch {
    /* a locked prototype: the submit event still works */
  }

  ["keydown", "pointerdown", "touchstart"].forEach(function (name) {
    d.addEventListener(
      name,
      function () {
        touches++;
      },
      { capture: true, passive: true },
    );
  });

  /* ---------- hello, and "connected" on ?sx_check ---------- */

  function badge(text, good) {
    var box = d.createElement("div");
    box.setAttribute("role", "status");
    box.textContent = text;
    box.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;" +
      "padding:12px 16px;border-radius:12px;font:600 14px/1.4 system-ui,sans-serif;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.18);color:#fff;background:" +
      (good ? "#0f766e" : "#b91c1c");
    d.body.appendChild(box);
    setTimeout(function () {
      box.remove();
    }, 10000);
  }

  var helloPath = null;

  function hello() {
    try {
      sayHello();
      tellTagsSoon();
    } catch (e) {
      log("hello", e);
    }
  }

  function sayHello() {
    if (helloPath === location.pathname) return;
    helloPath = location.pathname;
    watchOwn();
    var forms = leadForms();
    post(
      "hello",
      {
        k: KEY,
        v: VERSION,
        u: page(),
        t: d.title.slice(0, 200),
        f: forms,
        p: platform(),
      },
      function (status, answer) {
        log("hello", status, answer);
        welcome = status === 200 && !!answer && answer.site === "active";
        if (answer && answer.tags) takeTags(answer.tags);
        else if (status === 200) tellSoon();
        if (!CHECK) return;
        var site = answer && answer.site;
        if (status === 200 && site === "active")
          badge(
            "Sales XRay is connected. Lead forms on this page: " +
              forms +
              "." +
              tagWords(),
            true,
          );
        else if (site === "paused")
          badge("This site is paused in Sales XRay.", false);
        else if (site === "removed")
          badge(
            "This site was removed in Sales XRay. Add it back there.",
            false,
          );
        else
          badge(
            (answer && answer.detail) ||
              "Sales XRay can't be reached from this page.",
            false,
          );
      },
    );
  }

  function soon(fn, ms) {
    var timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };
  }

  var helloSoon = soon(hello, 500);
  ["pushState", "replaceState"].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      helloSoon();
      return result;
    };
  });
  w.addEventListener("popstate", helloSoon);

  function ready() {
    setTimeout(hello, CHECK ? 0 : 800);
    // Kept leads go again (not one still on its way); a day on, they are dropped.
    queue(function (waiting) {
      return waiting;
    });
    (store("sx_q") || []).forEach(function (item) {
      var age = Date.now() - item.at;
      if (age > 20000 && age < DAY) send(item);
    });
  }
  if (d.readyState === "complete") ready();
  else w.addEventListener("load", ready);

  function lead(data) {
    if (!data || typeof data !== "object") return;
    var fields = Object.keys(data)
      .slice(0, 40)
      .map(function (name) {
        var role = roleOf(
          { name: name, id: "", tagName: "INPUT" },
          "",
          "",
          name,
        );
        return {
          k: name.charAt(0).toUpperCase() + name.slice(1, 80),
          v: String(data[name]).slice(0, 1000),
          r: role,
        };
      })
      .filter(function (field) {
        return field.v && !SECRET.test(field.k);
      });
    if (fields.length) sendLead(fields, null);
  }

  // A site's own window.sx is never replaced: then it is window.__salesXray.lead({...}).
  w.__salesXray.lead = function (data) {
    try {
      lead(data);
    } catch (e) {
      log("lead", e);
    }
  };
  var saidNo = false;
  // The page's consent banner says yes or no; a no stops every later event from here.
  w.__salesXray.consent = function (yes) {
    consent = yes === true;
    if (!consent) keepLate(null);
    if (on.meta === "ours") w.fbq("consent", consent ? "grant" : "revoke");
    if (on.ga4 === "ours") w["ga-disable-" + tags.ga4] = !consent;
    if (on.clarity === "ours" && !consent) {
      w.clarity("consent", false);
      w.clarity("stop"); // it records again from the next page, after a yes
    }
    // Tag Manager can't be stopped once it runs: its tags are told, the way banners do it.
    if (on.gtm === "ours" && (!consent || saidNo)) {
      saidNo = !consent;
      var answer = consent ? "granted" : "denied";
      gtag("consent", "update", {
        ad_storage: answer,
        ad_user_data: answer,
        ad_personalization: answer,
        analytics_storage: answer,
      });
    }
    if (consent) startTags();
  };
  // Calls made before this file loaded wait in our own stand-in's list (see the top).
  var early = w.sx && Array.isArray(w.sx.q) ? w.sx.q : null;
  if (w.sx === undefined || early) {
    w.sx = function (command, data) {
      if (command === "lead") w.__salesXray.lead(data);
      if (command === "consent") w.__salesXray.consent(data);
    };
    (early || []).forEach(function (call) {
      w.sx(call[0], call[1]);
    });
  }
})();
