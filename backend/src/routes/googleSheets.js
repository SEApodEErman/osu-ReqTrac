const express = require('express');
const crypto = require('crypto');
const { getDatabase } = require('../db');
const { buildPublicSnapshot } = require('../utils/publicSnapshot');
const { getPublicQueueSummary, readPublicIntake, savePublicIntake } = require('../utils/publicQueue');
const { localDateString } = require('../utils/requestHold');
const { getGoogleConfig } = require('../googleConfig');

let safeStorage = null;
try {
  ({ safeStorage } = require('electron'));
} catch {
  // Standalone backend runs without Electron. Environment-only development
  // usage still works, but packaged desktop tokens use OS-backed encryption.
}

const router = express.Router();
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_URL = 'https://www.googleapis.com/drive/v3/files';
// Sheets accepts drive.file for spreadsheets this app creates. Broad access to
// every spreadsheet is unnecessary for the public-export workflow.
const SCOPES = ['https://www.googleapis.com/auth/drive.file'];
const pendingStates = new Map();

function credentials() {
  return getGoogleConfig();
}

function clientCredentialFields() {
  const { clientId, clientSecret } = credentials();
  return {
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {})
  };
}

function redirectUri(req) {
  return `http://${req.get('host')}/api/google/callback`;
}

function requireConfigured(res) {
  const { clientId } = credentials();
  if (clientId) return true;
  res.status(400).json({ error: 'Google Sheets is not configured.', setup: 'The app maintainer must bundle a Google Desktop OAuth client ID.' });
  return false;
}

async function settings(db, keys) {
  const rows = await db.all(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join(',')})`, keys);
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

async function save(db, key, value) {
  await db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, value);
}

function protectToken(value) {
  if (!value || !safeStorage?.isEncryptionAvailable?.()) return value || '';
  return `enc:${safeStorage.encryptString(value).toString('base64')}`;
}

function unprotectToken(value) {
  if (!value || !value.startsWith('enc:') || !safeStorage?.isEncryptionAvailable?.()) return value || '';
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
  } catch {
    return '';
  }
}

function unprotectStoredTokens(stored) {
  return {
    ...stored,
    google_access_token: unprotectToken(stored.google_access_token),
    google_refresh_token: unprotectToken(stored.google_refresh_token)
  };
}

async function saveToken(db, key, value) {
  await save(db, key, protectToken(value));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function diagnosticPage(title, message, details) {
  const detailText = JSON.stringify(details, null, 2);
  return `<!doctype html>
    <html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
    <body style="font-family: sans-serif; padding: 2rem; max-width: 60rem">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(message)}</p>
      <p>Diagnostic details (safe to share; do not share this page URL):</p>
      <pre style="white-space: pre-wrap; background: #f4f4f4; padding: 1rem">${escapeHtml(detailText)}</pre>
    </body></html>`;
}

async function googleFetch(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (!response.ok) {
    const nestedError = data?.error && typeof data.error === 'object' ? data.error : {};
    const googleError = {
      status: response.status,
      code: typeof data?.error === 'string' ? data.error : (nestedError.code || ''),
      description: data?.error_description || nestedError.message || '',
      uri: data?.error_uri || nestedError.error_uri || ''
    };
    const message = googleError.description || googleError.code || `Google API error (${response.status})`;
    const error = new Error(message);
    error.googleError = googleError;
    throw error;
  }
  return data;
}

async function tokenFromCode(req, code, verifier) {
  const body = { ...clientCredentialFields(), code, redirect_uri: redirectUri(req), grant_type: 'authorization_code', code_verifier: verifier };
  return googleFetch(TOKEN_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
}

async function accessToken(db, stored) {
  if (stored.google_access_token) return stored.google_access_token;
  if (!stored.google_refresh_token) throw new Error('Google account is not connected.');
  const refreshToken = unprotectToken(stored.google_refresh_token);
  const body = { ...clientCredentialFields(), refresh_token: refreshToken, grant_type: 'refresh_token' };
  const result = await googleFetch(TOKEN_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  await saveToken(db, 'google_access_token', result.access_token);
  return result.access_token;
}

async function authorized(db, stored, url, options = {}) {
  const safeStored = unprotectStoredTokens(stored);
  let token = await accessToken(db, safeStored);
  const call = (currentToken) => googleFetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${currentToken}` } });
  try { return await call(token); } catch (error) {
    if (!safeStored.google_refresh_token) throw error;
    await saveToken(db, 'google_access_token', '');
    token = await accessToken(db, { ...safeStored, google_access_token: '' });
    return call(token);
  }
}

function safeSheetTitle(value, usedTitles = new Set()) {
  const base = String(value || 'Category')
    .replace(/[\[\]:*?\/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || 'Category';
  let title = base;
  let suffix = 2;
  while (usedTitles.has(title.toLowerCase()) || title.toLowerCase() === 'dashboard') {
    const marker = ` (${suffix++})`;
    title = `${base.slice(0, 100 - marker.length)}${marker}`;
  }
  usedTitles.add(title.toLowerCase());
  return title;
}

function categorySheetModels(snapshot) {
  const used = new Set();
  return (snapshot.categoryDefinitions || []).map(category => {
    let layout = { metricHeader: 'Tags', metricKey: 'tags' };
    if (category.system_key === 'hitsounds' || category.view_type === 'standard') {
      layout = { metricHeader: 'Highest Stars', metricKey: 'highestStars' };
    }
    if (category.system_key === 'guest_difficulties' || category.view_type === 'guest_difficulties') {
      layout = { metricHeader: 'GD Stars / Gamemodes', metricKey: 'guestStars', includeModes: true };
    }
    const preferredTitle = category.system_key ? category.name : `ReqTrac - ${category.name}`;
    return { name: category.name, title: safeSheetTitle(preferredTitle, used), layout };
  });
}

function quotedSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

function sheetDate(value) {
  if (!value) return '';
  const dateText = String(value).slice(0, 10);
  const [year, month, day] = dateText.split('-').map(Number);
  if (!year || !month || !day) return '';
  return (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000;
}

function categoryRows(snapshot, categoryModel) {
  const { name: category, layout } = categoryModel;
  const headers = ['Artist', 'Title', 'Creator', 'Difficulties', layout.metricHeader, 'Map Status', 'Request Status', 'Priority', 'Deadline', 'Added Date', 'Completed Date', 'Notes', 'osu! Link'];
  const rows = snapshot.requests
    .filter((request) => request.categories.includes(category))
    .map((request) => [
      request.artist || '', request.title || '', request.creator || '',
      request.numDifficulties ? `${request.numDifficulties} ${request.numDifficulties === 1 ? 'diff' : 'diffs'}` : '—',
      layout.metricKey === 'tags' ? (request.tags || []).join(', ') || '—' : (Number(request[layout.metricKey]) ? Number(Number(request[layout.metricKey]).toFixed(2)) : '—'),
      request.mapStatus || 'Manual', request.status || '', request.priority || '',
      sheetDate(request.deadline), sheetDate(request.addedDate), sheetDate(request.completedDate), request.notes || '', request.osuUrl || ''
    ]);
  if (layout.includeModes) {
    const categoryRequests = snapshot.requests.filter(request => request.categories.includes(category));
    rows.forEach((row, index) => {
      const modes = categoryRequests[index]?.gamemodes || [];
      if (modes.length > 0) row[4] = `${typeof row[4] === 'number' ? row[4].toFixed(2) : row[4]} · ${modes.join(', ')}`;
    });
  }
  return [headers, ...rows];
}

function hexColor(hex) {
  return { red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 };
}

function sheetTheme(theme = 'light') {
  const isDark = theme === 'dark';
  return {
    osuPink: hexColor('#E84F91'),
    text: hexColor(isDark ? '#F2F2F2' : '#262626'),
    background: hexColor(isDark ? '#3B3B3B' : '#FFFFFF'),
    alternate: hexColor(isDark ? '#464646' : '#F3F3F3'),
    card: hexColor(isDark ? '#505050' : '#EEEEEE'),
    white: hexColor('#FFFFFF')
  };
}

function colorRule(sheetId, column, value, background, foreground, rowCount) {
  return { addConditionalFormatRule: { rule: { ranges: [{ sheetId, startRowIndex: 1, endRowIndex: rowCount, startColumnIndex: column, endColumnIndex: column + 1 }], booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=LOWER(${columnLetter(column)}2)="${value.toLowerCase()}"` }] }, format: { backgroundColor: hexColor(background), textFormat: { bold: true, foregroundColor: hexColor(foreground) } } } }, index: 0 } };
}

function columnLetter(index) {
  let value = '';
  let current = index + 1;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    value = String.fromCharCode(65 + remainder) + value;
    current = Math.floor((current - 1) / 26);
  }
  return value;
}

// Keep the exported star-rating colors aligned with RequestsTable.jsx. Google
// Sheets gradient rules only support three stops, so each numeric star cell is
// formatted with the exact interpolated color used by the app.
const STAR_DIFFICULTY_SPECTRUM = [
  { stars: 0.0, color: '#aaaaaa' },
  { stars: 0.1, color: '#aaaaaa' },
  { stars: 0.1, color: '#4290fb' },
  { stars: 1.25, color: '#4fc0ff' },
  { stars: 2.0, color: '#4fffd5' },
  { stars: 2.5, color: '#7cff4f' },
  { stars: 3.3, color: '#f6f05c' },
  { stars: 4.2, color: '#ff8068' },
  { stars: 4.9, color: '#ff4e6f' },
  { stars: 5.8, color: '#c645b8' },
  { stars: 6.7, color: '#6563de' },
  { stars: 7.7, color: '#18158e' },
  { stars: 9.0, color: '#000000' },
  { stars: 10.0, color: '#000000' }
];

const STAR_TEXT_SPECTRUM = [
  { stars: 9.0, color: '#f6f05c' },
  { stars: 9.9, color: '#ff8068' },
  { stars: 10.6, color: '#ff4e6f' },
  { stars: 11.5, color: '#c645b8' },
  { stars: 12.4, color: '#6563de' }
];

function interpolateHexColor(color1, color2, ratio) {
  const hex1 = color1.slice(1);
  const hex2 = color2.slice(1);
  const channels = [0, 2, 4].map((offset) => {
    const first = parseInt(hex1.slice(offset, offset + 2), 16);
    const second = parseInt(hex2.slice(offset, offset + 2), 16);
    return Math.round(first + (second - first) * ratio);
  });
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

function starDifficultyColor(stars) {
  if (stars <= 0) return '#aaaaaa';
  if (stars >= 10) return '#000000';
  for (let index = 0; index < STAR_DIFFICULTY_SPECTRUM.length - 1; index += 1) {
    const current = STAR_DIFFICULTY_SPECTRUM[index];
    const next = STAR_DIFFICULTY_SPECTRUM[index + 1];
    if (current.stars === next.stars) continue;
    if (stars >= current.stars && stars <= next.stars) {
      return interpolateHexColor(current.color, next.color, (stars - current.stars) / (next.stars - current.stars));
    }
  }
  return '#aaaaaa';
}

function starTextColor(stars) {
  if (stars < 6.5) return { red: 0, green: 0, blue: 0, alpha: 0.75 };
  if (stars < 9.0) return hexColor('#f6f05c');
  for (let index = 0; index < STAR_TEXT_SPECTRUM.length - 1; index += 1) {
    const current = STAR_TEXT_SPECTRUM[index];
    const next = STAR_TEXT_SPECTRUM[index + 1];
    if (stars >= current.stars && stars <= next.stars) {
      return hexColor(interpolateHexColor(current.color, next.color, (stars - current.stars) / (next.stars - current.stars)));
    }
  }
  return hexColor('#6563de');
}

function categoryFormatting(sheet, rowCount, theme, rows, layout) {
  const sheetId = sheet.properties.sheetId;
  const columnCount = 13;
  const { osuPink, text, background, alternate, white } = sheetTheme(theme);
  const requests = [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1, hideGridlines: true } }, fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: columnCount }, cell: { userEnteredFormat: { backgroundColor: background, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, foregroundColor: text }, horizontalAlignment: 'CENTER', wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,wrapStrategy,verticalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: columnCount }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 11, bold: true, foregroundColor: white }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { updateBorders: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: columnCount }, top: { style: 'NONE' }, bottom: { style: 'NONE' }, left: { style: 'NONE' }, right: { style: 'NONE' }, innerHorizontal: { style: 'NONE' }, innerVertical: { style: 'NONE' } } },
    { setBasicFilter: { filter: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: columnCount } } } }
  ];

  [150, 240, 160, 110, 125, 120, 125, 100, 120, 120, 120, 220, 220].forEach((pixelSize, index) => {
    requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 }, properties: { pixelSize }, fields: 'pixelSize' } });
  });
  [8, 9, 10].forEach((column) => {
    requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: rowCount, startColumnIndex: column, endColumnIndex: column + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd-mmm-yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } });
  });
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: rowCount, startColumnIndex: 12, endColumnIndex: 13 }, cell: { userEnteredFormat: { textFormat: { fontFamily: 'JetBrains Mono', foregroundColor: text, underline: true } } }, fields: 'userEnteredFormat.textFormat' } });

  (sheet.bandedRanges || []).forEach((bandedRange) => {
    if (bandedRange.bandedRangeId !== undefined) requests.push({ deleteBanding: { bandedRangeId: bandedRange.bandedRangeId } });
  });
  if (rowCount > 1) {
    requests.push({ addBanding: { bandedRange: { range: { sheetId, startRowIndex: 1, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: columnCount }, rowProperties: { firstBandColor: background, secondBandColor: alternate } } } });
  }
  (sheet.conditionalFormats || []).forEach((_rule, index, rules) => {
    requests.push({ deleteConditionalFormatRule: { sheetId, index: rules.length - index - 1 } });
  });
  if (rowCount > 1) {
    const colors = [
      [6, 'accepted', '#d7f4ed', '#008e6a'], [6, 'considering', '#fff0d7', '#a86600'], [6, 'working', '#d9ecfb', '#247bb8'], [6, 'completed', '#d9f7e5', '#208d4e'], [6, 'cancelled', '#fbdedb', '#bf3b2c'],
      [7, 'low', '#d9ecfb', '#247bb8'], [7, 'medium', '#fff0d7', '#a86600'], [7, 'high', '#fbdedb', '#bf3b2c'],
      [5, 'ranked', '#e8f2c7', '#5f7d00'], [5, 'loved', '#fde1ee', '#c43f7c'], [5, 'qualified', '#d9f1ff', '#0079b5'], [5, 'pending', '#fff0d7', '#a86600'], [5, 'wip', '#fff0d7', '#a86600'], [5, 'graveyard', '#ededf0', '#6f6d77']
    ];
    colors.forEach(([column, value, background, foreground]) => requests.push(colorRule(sheetId, column, value, background, foreground, rowCount)));

    if (layout.metricKey !== 'tags') {
      requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: rowCount, startColumnIndex: 4, endColumnIndex: 5 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
      rows.slice(1).forEach((row, index) => {
        const stars = Number(row[4]);
        if (!(stars > 0)) return;
        requests.push({
          repeatCell: {
            range: { sheetId, startRowIndex: index + 1, endRowIndex: index + 2, startColumnIndex: 4, endColumnIndex: 5 },
            cell: {
              userEnteredFormat: {
                backgroundColor: hexColor(starDifficultyColor(stars)),
                textFormat: { bold: true, foregroundColor: starTextColor(stars) }
              }
            },
            fields: 'userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.bold,userEnteredFormat.textFormat.foregroundColor'
          }
        });
      });
    }
  }
  return requests;
}

function dashboardRows(snapshot) {
  const { stats } = snapshot;
  const rows = [
    [`${snapshot.ownerUsername || 'osu!ReqTrac'}'s Requests Log`, '', '', ''],
    ['Last synced', sheetDate(localDateString(new Date(snapshot.exportedAt))), '', ''],
    snapshot.intake?.status ? ['Queue status', snapshot.intake.status, snapshot.intake.note, ''] : ['', '', '', ''],
    ['Overview', '', '', ''],
    ['Total Requests', stats.total, 'Active', stats.active],
    ['Completed', stats.completed, 'Due This Week', stats.dueSoon],
    ['', '', '', ''],
    ['Statistics', '', '', ''],
    ['Completed Requests', stats.completedCount, 'Drain Time Worked', stats.totalDrainTime],
    ['Ranked Completed', stats.rankedCompletedCount, 'Top Requester', stats.mostFrequentRequester || '—'],
    ['', '', '', ''],
    ['Yearly Breakdown', '', '', ''],
    ['Year', 'Completed', 'Drain Time', 'Top User']
  ];

  (stats.yearSummary || []).forEach((year) => rows.push([year.year, year.completedCount, year.totalDrainTime, year.mostRequestedUser || '—']));
  rows.push(['', '', '', ''], ['Requester Breakdown', '', '', ''], ['Username', 'Requests', '', '']);
  (stats.requesterBreakdown || []).forEach((requester) => rows.push([requester.username, requester.count, '', '']));

  return {
    rows,
    layout: {
      overviewHeader: 3,
      statsHeader: 7,
      yearlySection: 11,
      yearlyHeader: 12,
      requesterSection: 14 + (stats.yearSummary || []).length,
      requesterHeader: 15 + (stats.yearSummary || []).length
    }
  };
}

function dashboardFormatting(sheetId, rowCount, layout, theme) {
  const { osuPink, text, background, alternate, card, white } = sheetTheme(theme);
  const blue = hexColor('#D9ECFB');
  const green = hexColor('#D9F7E5');
  const red = hexColor('#FBDedb');
  const requests = [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 2, hideGridlines: true } }, fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: background, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, foregroundColor: text }, horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 16, bold: true, foregroundColor: white }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.overviewHeader, endRowIndex: layout.overviewHeader + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 12, bold: true, foregroundColor: white }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.statsHeader, endRowIndex: layout.statsHeader + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 12, bold: true, foregroundColor: white }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.yearlySection, endRowIndex: layout.yearlySection + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 12, bold: true, foregroundColor: white }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.yearlyHeader, endRowIndex: layout.yearlyHeader + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, bold: true, foregroundColor: white }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.requesterSection, endRowIndex: layout.requesterSection + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 12, bold: true, foregroundColor: white }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { repeatCell: { range: { sheetId, startRowIndex: layout.requesterHeader, endRowIndex: layout.requesterHeader + 1, startColumnIndex: 0, endColumnIndex: 4 }, cell: { userEnteredFormat: { backgroundColor: osuPink, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, bold: true, foregroundColor: white }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)' } },
    { updateBorders: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: 4 }, top: { style: 'NONE' }, bottom: { style: 'NONE' }, left: { style: 'NONE' }, right: { style: 'NONE' }, innerHorizontal: { style: 'NONE' }, innerVertical: { style: 'NONE' } } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 220 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 140 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 2, endIndex: 3 }, properties: { pixelSize: 220 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 3, endIndex: 4 }, properties: { pixelSize: 220 }, fields: 'pixelSize' } }
  ];

  const fillRange = (startRowIndex, endRowIndex, startColumnIndex, endColumnIndex, backgroundColor, foregroundColor = text, bold = false) => requests.push({ repeatCell: { range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }, cell: { userEnteredFormat: { backgroundColor, textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, bold, foregroundColor }, horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)' } });
  fillRange(2, 3, 0, 4, card, text, true);
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd-mmm-yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } });
  fillRange(4, 5, 0, 2, card);
  fillRange(4, 5, 2, 4, blue, hexColor('#247BB8'), true);
  fillRange(5, 6, 0, 2, green, hexColor('#208D4E'), true);
  fillRange(5, 6, 2, 4, red, hexColor('#BF3B2C'), true);
  fillRange(8, 10, 0, 4, alternate);
  fillRange(13, layout.requesterSection, 0, 4, background);
  if (layout.requesterSection > 15) fillRange(15, layout.requesterSection, 0, 4, alternate);
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: 13, endRowIndex: layout.requesterSection, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { textFormat: { fontFamily: 'JetBrains Mono', fontSize: 10, foregroundColor: text, underline: true } } }, fields: 'userEnteredFormat.textFormat' } });
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: layout.yearlyHeader + 1, endRowIndex: layout.requesterSection - 1, startColumnIndex: 0, endColumnIndex: 3 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0' } } }, fields: 'userEnteredFormat.numberFormat' } });
  return requests;
}

async function syncSheet(db, stored, snapshot, theme) {
  let spreadsheetId = stored.google_sheet_id;
  let spreadsheet;
  const sheetFields = 'sheets.properties,sheets.bandedRanges,sheets.conditionalFormats';
  const categoryModels = categorySheetModels(snapshot);
  if (!spreadsheetId) {
    spreadsheet = await authorized(db, stored, SHEETS_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties: { title: 'osu!ReqTrac Public Table' }, sheets: [{ properties: { title: 'Dashboard' } }, ...categoryModels.map(({ title }) => ({ properties: { title } }))] })
    });
    spreadsheetId = spreadsheet.spreadsheetId;
    await save(db, 'google_sheet_id', spreadsheetId);
  } else {
    spreadsheet = await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}?fields=${sheetFields}`, { method: 'GET' });
  }

  const existingSheets = new Map((spreadsheet.sheets || []).map((sheet) => [sheet.properties.title, sheet]));
  const structureChanges = [];
  if (!existingSheets.has('Dashboard')) structureChanges.push({ addSheet: { properties: { title: 'Dashboard' } } });
  categoryModels.filter(({ title }) => !existingSheets.has(title)).forEach(({ title }) => structureChanges.push({ addSheet: { properties: { title } } }));
  if (structureChanges.length) {
    await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}:batchUpdate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: structureChanges }) });
    spreadsheet = await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}?fields=${sheetFields}`, { method: 'GET' });
  }

  const sheetMap = new Map((spreadsheet.sheets || []).map((sheet) => [sheet.properties.title, sheet]));
  const dashboardSheet = sheetMap.get('Dashboard');
  const dashboardModel = dashboardRows(snapshot);
  const dashboard = dashboardModel.rows;
  const categoryData = new Map(categoryModels.map((category) => [category.title, categoryRows(snapshot, category)]));
  const formattingRequests = dashboardFormatting(dashboardSheet.properties.sheetId, dashboard.length, dashboardModel.layout, theme);
  categoryModels.forEach((category) => {
    const rows = categoryData.get(category.title);
    formattingRequests.push(...categoryFormatting(sheetMap.get(category.title), rows.length, theme, rows, category.layout));
  });

  // Clear old values before writing the new snapshot. Keeping this separate
  // from the formatting batch is essential: an updateCells request with the
  // userEnteredValue field mask and no values clears every targeted cell.
  const clearedRanges = [
    "'Dashboard'!A:D",
    ...categoryModels.map((category) => `${quotedSheetTitle(category.title)}!A:M`)
  ];
  await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}/values:batchClear`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ranges: clearedRanges })
  });

  await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}/values/${encodeURIComponent("'Dashboard'!A1:D" + dashboard.length)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ range: `'Dashboard'!A1:D${dashboard.length}`, majorDimension: 'ROWS', values: dashboard }) });

  for (const category of categoryModels) {
    const rows = categoryData.get(category.title);
    const range = `${quotedSheetTitle(category.title)}!A1:M${Math.max(rows.length, 1)}`;
    await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ range, majorDimension: 'ROWS', values: rows }) });
  }

  await authorized(db, stored, `${SHEETS_URL}/${spreadsheetId}:batchUpdate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: formattingRequests }) });

  await authorized(db, stored, `${DRIVE_URL}/${spreadsheetId}/permissions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'anyone', role: 'reader' }) }).catch((error) => { if (!/already exists|duplicate/i.test(error.message)) throw error; });
  const url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit?usp=sharing`;
  await save(db, 'google_sheet_url', url);
  return { spreadsheetId, url, syncedAt: snapshot.exportedAt };
}

router.get('/intake', async (_req, res, next) => {
  try { res.json(await readPublicIntake(await getDatabase())); } catch (error) { next(error); }
});

router.patch('/intake', async (req, res, next) => {
  try { res.json(await savePublicIntake(await getDatabase(), req.body)); } catch (error) { next(error); }
});

router.get('/summary', async (_req, res, next) => {
  try { res.json(await getPublicQueueSummary(await getDatabase())); } catch (error) { next(error); }
});

router.get('/status', async (_req, res, next) => {
  try {
    const db = await getDatabase();
    const stored = await settings(db, ['google_refresh_token', 'google_sheet_url', 'google_sheet_synced_at', 'google_has_connected']);
    const { clientId } = credentials();
    res.json({
      configured: !!clientId,
      connected: !!stored.google_refresh_token,
      hasConnected: !!stored.google_refresh_token || stored.google_has_connected === '1',
      sheetUrl: stored.google_sheet_url || null,
      syncedAt: stored.google_sheet_synced_at || null
    });
  } catch (error) { next(error); }
});

router.get('/auth-url', (req, res) => {
  if (!requireConfigured(res)) return;
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pendingStates.set(state, { expiresAt: Date.now() + 10 * 60 * 1000, verifier });
  const { clientId } = credentials();
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(req), response_type: 'code', access_type: 'offline', prompt: 'consent', scope: SCOPES.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  res.json({ url: url.toString() });
});

router.get('/callback', async (req, res) => {
  const pending = pendingStates.get(req.query.state);
  pendingStates.delete(req.query.state);
  if (!pending || pending.expiresAt < Date.now()) return res.status(400).send('Google authorization expired. Return to ReqTrac and try again.');
  if (req.query.error) {
    const config = credentials();
    return res.status(400).type('html').send(diagnosticPage(
      'Google authorization failed',
      req.query.error_description || req.query.error,
      {
        phase: 'authorization',
        error: req.query.error,
        error_description: req.query.error_description || '',
        error_uri: req.query.error_uri || '',
        clientIdPresent: Boolean(config.clientId),
        clientSecretPresent: Boolean(config.clientSecret)
      }
    ));
  }
  try {
    const tokenData = await tokenFromCode(req, req.query.code, pending.verifier);
    const db = await getDatabase();
    await saveToken(db, 'google_access_token', tokenData.access_token || '');
    if (tokenData.refresh_token) await saveToken(db, 'google_refresh_token', tokenData.refresh_token);
    await save(db, 'google_has_connected', '1');
    // The authorization starts in the user's external browser. Hand control
    // back to the installed app instead of loading the local UI in Chrome.
    res.type('html').send(`<!doctype html>
      <html><head><meta charset="utf-8"><title>Returning to osu!ReqTrac</title></head>
      <body style="font-family: sans-serif; padding: 2rem">
        <p>Authorization complete. Returning to osu!ReqTrac…</p>
        <a href="osureqtrac://oauth-complete">Return to osu!ReqTrac</a>
        <script>window.location.replace('osureqtrac://oauth-complete');</script>
      </body></html>`);
  } catch (error) {
    const config = credentials();
    res.status(500).type('html').send(diagnosticPage(
      'Google authorization failed',
      error.message,
      {
        phase: 'token_exchange',
        ...(error.googleError || { message: error.message }),
        clientIdPresent: Boolean(config.clientId),
        clientSecretPresent: Boolean(config.clientSecret)
      }
    ));
  }
});

router.post('/sync', async (req, res, next) => {
  try {
    if (!requireConfigured(res)) return;
    const db = await getDatabase();
    const stored = unprotectStoredTokens(await settings(db, ['google_access_token', 'google_refresh_token', 'google_sheet_id']));
    if (!stored.google_refresh_token) return res.status(400).json({ error: 'Connect a Google account first.' });
    const theme = req.body?.theme === 'dark' ? 'dark' : 'light';
    const result = await syncSheet(db, stored, await buildPublicSnapshot(), theme);
    await save(db, 'google_sheet_synced_at', result.syncedAt);
    res.json(result);
  } catch (error) { next(error); }
});

router.post('/disconnect', async (_req, res, next) => {
  try {
    const db = await getDatabase();
    await db.run("DELETE FROM settings WHERE key IN ('google_access_token', 'google_refresh_token', 'google_sheet_id', 'google_sheet_url', 'google_sheet_synced_at')");
    res.json({ success: true });
  } catch (error) { next(error); }
});

router.testUtils = {
  categoryRows,
  categorySheetModels,
  categoryFormatting,
  dashboardFormatting,
  syncSheet,
  safeSheetTitle,
  sheetDate,
  starDifficultyColor,
};

module.exports = router;
