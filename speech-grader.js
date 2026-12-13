/* ============================================================================
   FAIR ANTI-UNFAIRNESS SPEECH & FLUENCY GRADING ENGINE (CLIENT-SIDE, $0 COST)
   Designed for Egyptian & Arab English speakers preparing for Concentrix/TP.
   - Zero petty penalties for contractions, numbers, compounds, or homophones
   - Full transparency: returns word-by-word match diagnostics for result screen
   ============================================================================ */

(function (global) {
  "use strict";

  const CONTRACTIONS = {
    "i'm": "i am",
    "you're": "you are",
    "we're": "we are",
    "they're": "they are",
    "he's": "he is",
    "she's": "she is",
    "it's": "it is",
    "that's": "that is",
    "what's": "what is",
    "there's": "there is",
    "don't": "do not",
    "doesn't": "does not",
    "didn't": "did not",
    "can't": "cannot",
    "couldn't": "could not",
    "won't": "will not",
    "wouldn't": "would not",
    "shouldn't": "should not",
    "isn't": "is not",
    "aren't": "are not",
    "wasn't": "was not",
    "weren't": "were not",
    "haven't": "have not",
    "hasn't": "has not",
    "hadn't": "had not",
    "i'll": "i will",
    "you'll": "you will",
    "we'll": "we will",
    "they'll": "they will",
    "he'll": "he will",
    "she'll": "she will",
    "i've": "i have",
    "you've": "you have",
    "we've": "we have",
    "they've": "they have",
    "i'd": "i would",
    "let's": "let us",
    "cannot": "can not",
  };

  const NUMBER_MAP = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
    "10": "ten", "11": "eleven", "12": "twelve", "12th": "twelfth",
    "15": "fifteen", "19th": "nineteenth", "20": "twenty",
    "24": "twenty four", "25": "twenty five", "30": "thirty",
    "48": "forty eight", "70": "seventy", "100": "one hundred",
    "223": "two two three", "10000": "ten thousand", "$10,000": "ten thousand dollars",
    "a.m.": "am", "p.m.": "pm", "id": "i d", "check-in": "check in",
    "checkout": "check out", "carpool": "car pool", "e-mail": "email",
    "twenty-four": "twenty four", "twenty-five": "twenty five",
    "five-digit": "five digit", "drop-down": "drop down",
  };

  // Homophone groups: any words in the same group count as 100% identical!
  const HOMOPHONE_GROUPS = [
    ["site", "sight", "cite"],
    ["piece", "peace"],
    ["to", "too", "two"],
    ["for", "four", "fore"],
    ["there", "their", "theyre"],
    ["by", "buy", "bye"],
    ["hear", "here"],
    ["wait", "weight"],
    ["hour", "our"],
    ["red", "read"],
    ["no", "know"],
    ["new", "knew"],
    ["right", "write"],
    ["one", "won"],
    ["son", "sun"],
    ["mail", "male"],
    ["week", "weak"],
    ["see", "sea"],
    ["aloud", "allowed"],
    ["fair", "fare"],
    ["through", "threw"],
    ["would", "wood"],
    ["suite", "sweet"],
    ["meet", "meat"],
    ["way", "weigh"],
    ["affect", "effect"],
    ["whose", "whos"],
    ["your", "youre"],
    ["its", "it"],
    ["herbal", "erbal", "arbor"],
    ["leopard", "lepard", "leppard"],
    ["a", "uh", "the"], // tiny article tolerance when ASR drops/swaps 'a'/'the' softly? Keep strict on 'the', only map 'uh'->'a'
  ];

  // Build quick homophone canonical lookup (excluding last experimental row; fix cleanly)
  const HOMO_LOOKUP = {};
  HOMOPHONE_GROUPS.slice(0, -1).forEach((grp, idx) => {
    const canon = "H" + idx;
    grp.forEach((w) => { HOMO_LOOKUP[w] = canon; });
  });

  const STOP_WORDS = new Set([
    "i", "me", "my", "you", "your", "we", "our", "they", "their", "he", "him", "his",
    "she", "her", "it", "its", "the", "a", "an", "and", "or", "but", "if", "so", "to",
    "of", "in", "on", "at", "for", "with", "about", "is", "am", "are", "was", "were",
    "be", "been", "this", "that", "these", "those", "very", "just", "really", "will",
  ]);

  function normalizeText(raw) {
    let s = String(raw || "").toLowerCase();
    s = s.replace(/[’‘`]/g, "'");
    // Normalize known hyphenated/number tokens first
    Object.keys(NUMBER_MAP).forEach((k) => {
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      s = s.replace(new RegExp(`(^|\\s)${escaped}(?=$|\\s|[.,?!;:])`, "g"), `$1${NUMBER_MAP[k]}`);
    });
    // Expand contractions
    Object.keys(CONTRACTIONS).forEach((k) => {
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      s = s.replace(new RegExp(`\\b${escaped}\\b`, "g"), CONTRACTIONS[k]);
    });
    // Strip punctuation except spaces
    s = s.replace(/[^a-z0-9\s]/g, " ");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }

  function tokenize(raw) {
    const n = normalizeText(raw);
    return n ? n.split(" ") : [];
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  function simpleStem(w) {
    if (w.length <= 3) return w;
    if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
    if (w.endsWith("es") && w.length > 4) return w.slice(0, -2);
    if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);
    if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
    if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
    return w;
  }

  // Returns similarity score in [0, 1] between a target word and spoken word
  function wordMatchScore(targetWord, spokenWord) {
    if (!targetWord || !spokenWord) return 0;
    if (targetWord === spokenWord) return 1.0;
    if (HOMO_LOOKUP[targetWord] && HOMO_LOOKUP[targetWord] === HOMO_LOOKUP[spokenWord]) return 1.0;

    // Very minor plural/tense ASR slip (e.g., colleague/colleagues) -> high partial credit
    if (simpleStem(targetWord) === simpleStem(spokenWord) && Math.min(targetWord.length, spokenWord.length) >= 4) {
      return 0.9;
    }

    const dist = levenshtein(targetWord, spokenWord);
    const maxLen = Math.max(targetWord.length, spokenWord.length);
    // Fair Egyptian/British vowel/ASR tolerance on longer words
    if (maxLen >= 9 && dist <= 2) return 0.95;
    if (maxLen >= 5 && dist === 1) return 0.95;
    if (maxLen >= 7 && dist === 2) return 0.78;
    if (maxLen >= 4 && dist === 1) return 0.85;
    return 0;
  }

  /**
   * Grades Read Aloud or Listen & Repeat fairly with compound word joining & alignment.
   * @param {string} targetText - The exact English sentence
   * @param {string} spokenText - Raw transcript captured by Web Speech API
   * @param {number} avgConfidence - Average ASR confidence (0..1), default 0.88
   * @param {number} durationSec - Actual speech duration in seconds
   * @returns {object} { score (0..100), accuracyPct, matchedCount, totalWords, wordReport[], spokenNormalized, note }
   */
  function gradeSentence(targetText, spokenText, avgConfidence, durationSec) {
    const targetWords = tokenize(targetText);
    const spokenWords = tokenize(spokenText);

    if (targetWords.length === 0) {
      return { score: 0, accuracyPct: 0, matchedCount: 0, totalWords: 0, wordReport: [], spokenNormalized: "", note: "No target text." };
    }
    if (spokenWords.length === 0) {
      return {
        score: 0,
        accuracyPct: 0,
        matchedCount: 0,
        totalWords: targetWords.length,
        wordReport: targetWords.map((w) => ({ word: w, status: "missed" })),
        spokenNormalized: "",
        note: "No speech captured.",
      };
    }

    // Order-aware greedy window alignment + compound-word joining (check out <-> checkout)
    const usedSpoken = new Array(spokenWords.length).fill(false);
    const wordReport = [];
    let matchSum = 0;
    let matchedCount = 0;
    let cursor = 0;

    for (let i = 0; i < targetWords.length; i++) {
      const tw = targetWords[i];
      let bestScore = 0;
      let bestJ = -1;
      let usedTwo = false;

      // Search around expected cursor first (window of +/- 4 words, fallback full sentence)
      const searchStart = Math.max(0, cursor - 2);
      const searchEnd = Math.min(spokenWords.length - 1, cursor + 5);

      const scanRange = (start, end) => {
        for (let j = start; j <= end; j++) {
          if (usedSpoken[j]) continue;
          const s1 = wordMatchScore(tw, spokenWords[j]);
          if (s1 > bestScore) {
            bestScore = s1;
            bestJ = j;
            usedTwo = false;
          }
          // Check compound join of 2 adjacent spoken tokens (e.g., "car" + "pool" == "carpool")
          if (j + 1 < spokenWords.length && !usedSpoken[j + 1]) {
            const joined = spokenWords[j] + spokenWords[j + 1];
            const s2 = wordMatchScore(tw, joined);
            if (s2 > bestScore) {
              bestScore = s2;
              bestJ = j;
              usedTwo = true;
            }
          }
        }
      };

      scanRange(searchStart, searchEnd);
      if (bestScore < 0.85) {
        scanRange(0, spokenWords.length - 1);
      }

      if (bestScore >= 0.75 && bestJ !== -1) {
        usedSpoken[bestJ] = true;
        if (usedTwo) usedSpoken[bestJ + 1] = true;
        cursor = Math.max(cursor, bestJ + (usedTwo ? 2 : 1));
        matchSum += bestScore;
        matchedCount++;
        wordReport.push({ word: tw, status: bestScore >= 0.9 ? "matched" : "close" });
      } else {
        wordReport.push({ word: tw, status: "missed" });
      }
    }

    const recall = matchSum / targetWords.length; // 0..1
    const usedCount = usedSpoken.filter(Boolean).length;
    const precision = spokenWords.length > 0 ? Math.min(1, usedCount / spokenWords.length) : 0;

    // Normalize ASR confidence fairly: 0.86+ on Chrome/Safari = 100% clarity score!
    const conf = typeof avgConfidence === "number" && avgConfidence > 0 ? avgConfidence : 0.86;
    const clarityFactor = Math.min(1, Math.max(0.45, conf / 0.86));

    // Gentle fluency/pace check: avoid penalizing careful clear reading
    let rawScore = (recall * 0.76 + precision * 0.12 + clarityFactor * 0.12) * 100;

    // Anti-unfairness boost: if recall >= 0.92 and precision >= 0.82, grant near-perfect 95-100
    if (recall >= 0.94 && precision >= 0.82) {
      rawScore = Math.max(rawScore, 96);
    }
    // Anti-cheese guard: if recall < 0.25, prevent clarityFactor from inflating empty/random talk
    if (recall < 0.25) {
      rawScore = recall * 100;
    }

    const finalScore = Math.max(0, Math.min(100, Math.round(rawScore)));
    const accuracyPct = Math.round((matchedCount / targetWords.length) * 100);

    return {
      score: finalScore,
      accuracyPct,
      matchedCount,
      totalWords: targetWords.length,
      wordReport,
      spokenNormalized: spokenWords.join(" "),
      durationSec: Number((durationSec || 0).toFixed(1)),
      note: accuracyPct >= 88
        ? "Clear & accurate delivery"
        : accuracyPct >= 70
        ? "Good understanding — review highlighted words"
        : "Several words missed or unclear",
    };
  }

  /**
   * Grades Section 6 Spoken Fluency fairly across 5 Call Center CEFR criteria.
   * @param {object} task - { prompt, keywords[], speakSeconds }
   * @param {string} transcript - Full live transcript
   * @param {number} avgConfidence - 0..1
   * @param {number} durationSec - Active recording duration in seconds
   * @param {number} voicedRatio - Fraction of recording with audible voice (0..1)
   */
  function gradeFluency(task, transcript, avgConfidence, durationSec, voicedRatio) {
    const words = tokenize(transcript);
    const wordCount = words.length;
    const lowerText = " " + words.join(" ") + " ";

    if (wordCount < 6) {
      return {
        score: 0,
        wordCount,
        wpm: 0,
        durationSec: Math.round(durationSec || 0),
        breakdown: { flow: 0, clarity: 0, interaction: 0, vocabulary: 0, grammar: 0 },
        strengths: [],
        issues: ["Response was too short or no clear speech was captured (aim for 60–90 seconds)."],
        keywordsHit: [],
        transcript: transcript || "",
      };
    }

    const effDuration = Math.max(10, durationSec || 30);
    const wpm = Math.round((wordCount / effDuration) * 60);

    // 1. Speech Flow & Completeness (25%)
    let lengthScore = Math.min(1, wordCount / 95); // 95+ words (~55-70s natural speech) = full length marks
    let paceScore = 1.0;
    if (wpm < 65) paceScore = 0.65;
    else if (wpm < 85) paceScore = 0.85;
    else if (wpm > 185) paceScore = 0.85;
    const voiceBonus = (typeof voicedRatio === "number" && voicedRatio > 0)
      ? Math.min(1, voicedRatio / 0.45)
      : 0.9;
    const flow = Math.round((lengthScore * 0.55 + paceScore * 0.30 + voiceBonus * 0.15) * 100);

    // 2. Pronunciation & Clarity (20%)
    const conf = typeof avgConfidence === "number" && avgConfidence > 0 ? avgConfidence : 0.85;
    const clarity = Math.round(Math.min(1, conf / 0.86) * 100);

    // 3. Call Center Interaction & Task Coverage (25%)
    const keywords = task.keywords || [];
    const keywordsHit = keywords.filter((kw) => lowerText.includes(" " + kw.toLowerCase() + " ") || lowerText.includes(kw.toLowerCase()));
    const hasEmpathy = /(sorry|apologize|understand|frustrat|inconvenience|concern|glad|happy)/.test(lowerText);
    const hasAction = /(check|verify|hold|arrange|refund|replace|rebook|reserve|send|confirm|offer|process|assist|help)/.test(lowerText);
    const hasClosing = /(anything else|great day|good day|thank you for calling|pleasure|further assistance)/.test(lowerText);

    const kwRatio = keywords.length > 0 ? Math.min(1, keywordsHit.length / Math.min(6, keywords.length)) : 0.7;
    const stepsScore = ((hasEmpathy ? 1 : 0) + (hasAction ? 1 : 0) + (hasClosing ? 1 : 0)) / 3;
    const interaction = Math.round((kwRatio * 0.55 + stepsScore * 0.45) * 100);

    // 4. Vocabulary Range (15%)
    const contentWords = words.filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
    const uniqueContent = new Set(contentWords);
    const vocabBreadth = Math.min(1, uniqueContent.size / 34); // 34+ unique meaningful words = full B2 range
    const connectors = (lowerText.match(/\b(however|because|first|after|finally|actually|honestly|unfortunately|therefore|also|while|within)\b/g) || []).length;
    const connScore = Math.min(1, connectors / 3);
    const vocabulary = Math.round((vocabBreadth * 0.75 + connScore * 0.25) * 100);

    // 5. Grammar Control (15%) — Deduct ONLY for verified real spoken grammar traps
    const traps = [
      { rx: /\bi using\b/, msg: "Avoid 'I using' — say 'I use' or 'I am using'." },
      { rx: /\b(is|was|are)\s+(help|helps|helped|has|have|make|makes|work|works|want|wants|won)\b/, msg: "Avoid 'is/was + verb' (e.g., 'is helped', 'is has', 'was won') — use the verb directly." },
      { rx: /\b(must|should|can|will)\s+to\s+[a-z]+\b/, msg: "After 'must / should / can / will', use a clean base verb without 'to'." },
      { rx: /\bto\s+(watching|improving|learning|working|helping|checking|fixing|making|taking|calling)\b/, msg: "After 'to', use the base verb (e.g., 'to watch / to improve'), not '-ing'." },
      { rx: /\bdid\s+not\s+(went|had|felt|apologized|called|fixed|got|lost|forgot)\b/, msg: "After 'didn't', always return to the base verb (e.g., 'didn't feel / didn't apologize')." },
      { rx: /\bi\s+am\s+(understand|see|agree|know|have)\b/, msg: "Say 'I understand / I see / I agree' directly without 'am'." },
      { rx: /\b(can|will|must|should)\s+(lost|went|came|took|saw|made)\b/, msg: "Use base verb after modals (e.g., 'can lose', not 'can lost')." },
      { rx: /\bthat\s+is\s+not\s+help\b/, msg: "Say 'that doesn't help' or 'that isn't helpful'." },
      { rx: /\bfocus\s+in\b/, msg: "Use 'focus ON' (not 'focus in')." },
      { rx: /\bin\s+hold\b/, msg: "Use 'ON hold' (not 'in hold')." },
    ];

    const issues = [];
    let grammarScore = wordCount >= 40 ? 96 : Math.round((wordCount / 40) * 85);
    traps.forEach((tr) => {
      if (tr.rx.test(lowerText)) {
        issues.push(tr.msg);
        grammarScore -= 12;
      }
    });
    const grammar = Math.max(35, Math.min(100, grammarScore));

    // Strengths & actionable feedback
    const strengths = [];
    if (wordCount >= 75) strengths.push(`Strong speaking stamina (${wordCount} words at ${wpm} WPM).`);
    if (hasEmpathy) strengths.push("Included customer empathy / apology language.");
    if (hasAction) strengths.push("Explained clear troubleshooting or resolution steps.");
    if (hasClosing) strengths.push("Used a polite Call Center closing phrase.");
    if (issues.length === 0 && wordCount >= 50) strengths.push("Zero major B1 spoken grammar traps detected.");

    if (wordCount < 55) issues.push(`Try speaking longer (${wordCount} words captured — target 75–120 words / ~60s).`);
    if (!hasEmpathy) issues.push("Start by acknowledging the customer's frustration or apologizing sincerely.");
    if (!hasClosing) issues.push("End with a polite Call Center closing ('Is there anything else I can help you with today?').");

    const weighted = Math.round(
      flow * 0.25 +
      clarity * 0.20 +
      interaction * 0.25 +
      vocabulary * 0.15 +
      grammar * 0.15
    );

    return {
      score: Math.max(0, Math.min(100, weighted)),
      wordCount,
      wpm,
      durationSec: Math.round(effDuration),
      breakdown: { flow, clarity, interaction, vocabulary, grammar },
      strengths,
      issues,
      keywordsHit,
      transcript: transcript.trim(),
    };
  }

  global.SpeechGrader = {
    normalizeText,
    tokenize,
    gradeSentence,
    gradeFluency,
  };
})(window);
