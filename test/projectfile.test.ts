import { describe, expect, it } from 'vitest';
import { projectFileName } from '../src/store/projects';

describe('project file name', () => {
  it('carries the local date and time', () => {
    expect(projectFileName('嘉定縣志', new Date(2026, 10, 29, 15, 3, 7))).toBe('嘉定縣志_20261129-150307.ctext-project.json');
  });
  it('replaces characters not allowed in file names', () => {
    expect(projectFileName('卷一/卷二: "序"?', new Date(2026, 0, 2, 3, 4, 5))).toBe('卷一_卷二_ _序__20260102-030405.ctext-project.json');
    expect(projectFileName('  ', new Date(2026, 0, 2, 3, 4, 5))).toBe('project_20260102-030405.ctext-project.json');
  });
});
