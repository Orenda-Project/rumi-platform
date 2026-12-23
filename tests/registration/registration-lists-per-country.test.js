/**
 * The registration form's organisation and subject lists follow the teacher's
 * country. An Indian teacher was offered FDE, PEF, STEDA and Islamiat; a
 * deployment can now put its own partners at the top of a country's list.
 */

const {
  organizationsForCountry, subjectsForCountry, professionalInfoData,
} = require('../../bot/shared/config/registration-data');

const ids = (list) => list.map((o) => o.id);

test('Pakistan keeps its partner list', () => {
  expect(ids(organizationsForCountry('PK', {}))).toEqual(expect.arrayContaining(['fde', 'tcf', 'pef', 'unicef', 'none', 'other']));
});

test('India sees no Pakistani partners, only the international ones, None and Other', () => {
  expect(ids(organizationsForCountry('IN', {}))).toEqual(['british_council', 'usaid', 'unicef', 'world_bank', 'none', 'other']);
});

test('a deployment\'s own partners for a country come first', () => {
  const env = { REGISTRATION_ORGANIZATIONS_IN: 'Pratham; Akanksha Foundation ;' };
  const list = organizationsForCountry('in', env);
  expect(list.slice(0, 2)).toEqual([
    { id: 'org_pratham', title: 'Pratham' },
    { id: 'org_akanksha_foundation', title: 'Akanksha Foundation' },
  ]);
  expect(ids(list).slice(-2)).toEqual(['none', 'other']);
});

test('subjects follow the country', () => {
  expect(ids(subjectsForCountry('IN'))).toEqual(expect.arrayContaining(['hindi', 'evs', 'social_science']));
  expect(ids(subjectsForCountry('IN'))).not.toEqual(expect.arrayContaining(['urdu']));
  expect(ids(subjectsForCountry('IN'))).not.toContain('islamiat');
  expect(ids(subjectsForCountry('PK'))).toEqual(expect.arrayContaining(['urdu', 'islamiat', 'social_studies']));
  expect(ids(subjectsForCountry('PK'))).not.toContain('hindi');
  const other = ids(subjectsForCountry('KE'));
  expect(other).toEqual(expect.arrayContaining(['maths', 'english', 'science', 'social_studies', 'other']));
  expect(other).not.toEqual(expect.arrayContaining(['urdu']));
  expect(other).not.toContain('hindi');
});

test('the professional screen gets all three lists for the country', () => {
  const data = professionalInfoData('IN');
  expect(Object.keys(data)).toEqual(['organizations', 'grades', 'subjects']);
  expect(ids(data.organizations)).not.toContain('fde');
});
