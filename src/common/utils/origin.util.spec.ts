import { parseCorsOrigins, parseOriginList } from './origin.util';

describe('origin util', () => {
  it('normalizes a single trailing slash so browser Origin headers match', () => {
    expect(parseCorsOrigins('https://web.example.com/')).toBe('https://web.example.com');
    expect(parseOriginList('https://web.example.com/')).toEqual(['https://web.example.com']);
  });

  it('normalizes comma-separated origins', () => {
    expect(parseCorsOrigins('https://web.example.com/, https://admin.example.com/')).toEqual([
      'https://web.example.com',
      'https://admin.example.com',
    ]);
    expect(parseOriginList('https://web.example.com/, https://admin.example.com/')).toEqual([
      'https://web.example.com',
      'https://admin.example.com',
    ]);
  });
});
