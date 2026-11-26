// What Quinn knows how to search. A table is recognised by its field names, so no table or
// database IDs live in the code; the Baserow token decides which of these are reachable.
//
//   match     fields that must all exist for a table to be this kind
//   main      card text: the first of these that isn't empty
//   byline    short fields shown under the text
//   also      further fields that are shown and searched
//   date      field used for dates ("last month"); omit if the table has none
//   semantic  false for short structured records where matching by meaning adds nothing

export const COLLECTIONS = [
  { key: 'quinn', label: 'Quinn', match: ['Text', 'Created', 'Archived', 'Source'],
    main: ['Text'], date: 'Created', source: 'Source', hideIf: 'Archived' },
  { key: 'seneca', label: 'Seneca', match: ['Quote', 'Author', 'My Comments'],
    main: ['Quote', 'My Comments'], byline: ['Author'], also: ['My Comments'], date: 'Created' },
  { key: 'cannon', label: 'Cannon', match: ['passage_text', 'note_text', 'source_location'],
    main: ['passage_text', 'note_text', 'title'], byline: ['title'], also: ['note_text', 'notebooks', 'tags'],
    date: 'last_updated', tags: 'tags' },
  { key: 'winston', label: 'Winston', match: ['highlight_text', 'book_title', 'highlight_uid'],
    main: ['highlight_text', 'comment'], byline: ['book_title', 'author'], also: ['comment'], date: 'source_added_at' },
  { key: 'dallin', label: 'Dallin', match: ['title', 'quote', 'note', 'URL'],
    main: ['quote', 'note', 'title'], byline: ['title'], also: ['note', 'tags'], url: 'URL', tags: 'tags' },
  { key: 'domains', label: 'Domains', match: ['URL', 'Registrar', 'Expiration'],
    main: ['URL'], byline: ['Status', 'Registrar'], also: [], url: 'URL', semantic: false,
    labelled: ['Expiration'] },
  { key: 'domains', label: 'Domains', match: ['URL', 'Notes', 'Routes'],
    main: ['URL'], byline: [], also: ['Notes'], url: 'URL', semantic: false, labelled: ['Routes'] },
];

export const matchProfile = (fieldNames) => {
  const have = new Set(fieldNames);
  return COLLECTIONS.find((c) => c.match.every((f) => have.has(f))) || null;
};
