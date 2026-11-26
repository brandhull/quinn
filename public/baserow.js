const root = (baseUrl) => baseUrl.replace(/\/$/, '');

async function getJson(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Token ${token}` } });
  if (!res.ok) throw new Error(`Baserow ${res.status}`);
  return res.json();
}

// Every table the token can read.
export const listTables = ({ baseUrl, token }) => getJson(`${root(baseUrl)}/api/database/tables/all-tables/`, token);

export const listFields = ({ baseUrl, token }, tableId) =>
  getJson(`${root(baseUrl)}/api/database/fields/table/${tableId}/`, token);

export async function fetchRows({ baseUrl, token }, tableId) {
  const rows = [];
  let url = `${root(baseUrl)}/api/database/rows/table/${tableId}/?user_field_names=true&size=200`;
  while (url) {
    const data = await getJson(url, token);
    rows.push(...data.results);
    // Baserow returns `next` as http://; the downgrade makes fetch drop the Authorization header.
    url = data.next ? data.next.replace(/^http:/, 'https:') : null;
  }
  return rows;
}
