// Settings without a place of their own on the page: a module's (also one the assistant built for itself)
// and the rarely used ones. Drawn from the declarations, so a new setting shows up by being declared.

// Not offered here: a testing switch that lets changes in without the person (settings.json only).
const NOT_ON_PAGE = ['repair.self_apply'];

// rows: /api/settings · onPage: names the form already has -> the rows to draw
export function moreSettings(rows, onPage) {
  return rows.filter((r) => !onPage.includes(r.key) && !NOT_ON_PAGE.includes(r.key));
}

// What the field holds -> the setting's own type (undefined: not a value of that type, nothing is saved)
export function fieldValue(row, field) {
  if (row.type === 'boolean') return field.checked;
  if (row.type === 'integer') return /^-?\d+$/.test(field.value.trim()) ? Number(field.value) : undefined;
  return field.value;
}
