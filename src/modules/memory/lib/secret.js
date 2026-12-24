// Does a text to keep look like a credential? Code only, closed rules. Memory asks before keeping one
// (D-967: it used to keep it and warn after). It is the person's own folder: they may still say yes.
//   password · card · key · id_number — or null.

const WORD = /(password|passwd|passcode|\bpin\b|비밀\s*번호|비번|패스워드|암호|핀\s*번호|보안\s*카드|\bcvc\b|\bcvv\b|\botp\b)/i;
// A value next to the word: a run of 4+ that is not plain words (has a digit or a symbol).
const VALUE = /(?:^|\s|[:=은는이가])\S*?(?=\S*[0-9!@#$%^&*_+=~?])[\w!@#$%^&*_+=~?.-]{4,}/u;
const KEY = /\b(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,})/;
const ID_NUMBER = /\b\d{6}-?[1-4]\d{6}\b/;

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function secretKind(text) {
  const t = String(text || '');
  if (KEY.test(t)) return 'key';
  for (const m of t.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'card';
  }
  if (ID_NUMBER.test(t)) return 'id_number';
  const w = t.match(WORD);
  if (w && VALUE.test(t.slice(w.index + w[0].length))) return 'password';
  return null;
}
