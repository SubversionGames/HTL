// Cloud Functions for Hometowns Trivia League (markQuestionUsed, verifyAdmin, readSheet).
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { GoogleAuth } = require("google-auth-library");
const { google } = require("googleapis");
const crypto = require("crypto");

// Reference the secret we stored
const SERVICE_ACCOUNT_KEY = defineSecret("GOOGLE_SERVICE_ACCOUNT_KEY");

// Admin password for the game's login screen (stored as a secret, never in the page code)
const ADMIN_PASSWORD = defineSecret("ADMIN_PASSWORD");

// Your Google Sheet ID
const SHEET_ID = "1EN3FSORt1A0TKcHcnaz62CDF0rdGABVGG_2IuYEja7o";

exports.markQuestionUsed = onRequest(
    { secrets: [SERVICE_ACCOUNT_KEY], cors: true },
    async (req, res) => {
        try {
            // Only allow POST requests
            if (req.method !== "POST") {
                return res.status(405).json({ error: "Method not allowed" });
            }

            // Get the data sent from the game
            const { tabName, row, col, matchName, team1Name, team2Name } = req.body;

            if (!tabName || (!row && !col) || !matchName) {
                return res.status(400).json({ error: "Missing required fields" });
            }

            // Build the "Last Used" stamp
            const now = new Date();
            const easternDate = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York',
                month: '2-digit',
                day: '2-digit'
            }).formatToParts(now);
            const month = easternDate.find(p => p.type === 'month').value;
            const day = easternDate.find(p => p.type === 'day').value;
            const dateStamp = `${month}.${day} | ${matchName} | ${team1Name} vs ${team2Name}`;

            // Authenticate using the Service Account
            const keyFile = JSON.parse(SERVICE_ACCOUNT_KEY.value());
            const auth = new GoogleAuth({
                credentials: keyFile,
                scopes: ["https://www.googleapis.com/auth/spreadsheets"],
            });

            const sheets = google.sheets({ version: "v4", auth });

            // Build the cell range to write to
            // For Closest To: col C (column 3), specific row
            // For Shootout: row 2, specific column
            let range;
            if (row) {
                // Closest To - write to column C of the given row
                range = `${tabName}!C${row}`;
            } else {
                // Shootout - write to row 2 of the given column
                const colLetter = String.fromCharCode(65 + col); // 0=A, 1=B, etc.
                range = `${tabName}!${colLetter}2`;
            }

            // Write to the Sheet
            await sheets.spreadsheets.values.update({
                spreadsheetId: SHEET_ID,
                range: range,
                valueInputOption: "RAW",
                requestBody: {
                    values: [[dateStamp]],
                },
            });

            return res.status(200).json({ 
                success: true, 
                message: `Marked ${range} as used: ${dateStamp}` 
            });

        } catch (error) {
            console.error("Error marking question as used:", error);
            return res.status(500).json({ error: error.message });
        }
    }
);

// ---------------------------------------------------------------------------
// verifyAdmin: the game's admin login asks this function whether a password is right,
// so the password itself no longer has to be written into the page's code.
// ---------------------------------------------------------------------------
const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest();

exports.verifyAdmin = onRequest(
    { secrets: [ADMIN_PASSWORD], cors: true },
    async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).json({ error: "Method not allowed" });
        }
        const guess = req.body && req.body.password;
        if (typeof guess !== "string" || guess.length === 0 || guess.length > 200) {
            return res.status(400).json({ ok: false });
        }
        // Compare fixed-length hashes so the check takes the same time however close the guess is
        const ok = crypto.timingSafeEqual(sha256(guess), sha256(ADMIN_PASSWORD.value().trim()));
        if (!ok) {
            // A short pause on every wrong guess makes rapid guessing slow
            await new Promise((resolve) => setTimeout(resolve, 750));
        }
        return res.status(200).json({ ok });
    }
);

// ---------------------------------------------------------------------------
// readSheet: read-only access to the question sheet for the game, so the Google
// API key does not have to be written into the page's code. It answers in the same
// shape Google does: the list of tabs, or the values of one tab/range.
//   GET /readSheet                      -> { sheets: [{ properties: { title, hidden } }] }
//   GET /readSheet?tab=NAME&range=A2:F25 -> { values: [[...]] }
// ---------------------------------------------------------------------------
const RANGE_PATTERN = /^[A-Z]{1,2}[0-9]{1,4}:[A-Z]{1,2}[0-9]{1,4}$/;

exports.readSheet = onRequest(
    { secrets: [SERVICE_ACCOUNT_KEY], cors: true },
    async (req, res) => {
        try {
            if (req.method !== "GET") {
                return res.status(405).json({ error: "Method not allowed" });
            }
            const tab = req.query.tab;
            const range = req.query.range;
            const wantsMeta = tab === undefined && range === undefined;
            if (!wantsMeta && (typeof tab !== "string" || tab.length === 0 || tab.length > 100 || /[!'\n\r]/.test(tab) ||
                typeof range !== "string" || !RANGE_PATTERN.test(range))) {
                return res.status(400).json({ error: "Bad tab or range" });
            }
            const keyFile = JSON.parse(SERVICE_ACCOUNT_KEY.value());
            const auth = new GoogleAuth({
                credentials: keyFile,
                scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
            });
            const sheets = google.sheets({ version: "v4", auth });

            if (wantsMeta) {
                const meta = await sheets.spreadsheets.get({
                    spreadsheetId: SHEET_ID,
                    fields: "sheets.properties(title,hidden)",
                });
                return res.status(200).json({ sheets: meta.data.sheets || [] });
            }
            const result = await sheets.spreadsheets.values.get({
                spreadsheetId: SHEET_ID,
                range: `'${tab}'!${range}`,
            });
            return res.status(200).json({ values: result.data.values || [] });
        } catch (error) {
            console.error("Error reading sheet:", error);
            return res.status(500).json({ error: "Could not read the sheet" });
        }
    }
);
