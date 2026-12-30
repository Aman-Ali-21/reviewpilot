import { describe, expect, it } from 'vitest';
import { describeError } from './describe-error.ts';

describe('describeError', () => {
  it('keeps only the name, code and message', () => {
    const error = Object.assign(new TypeError('no'), { code: 'E1', command: { args: ['secret'] } });
    expect(describeError(error)).toEqual({ name: 'TypeError', code: 'E1', message: 'no' });
  });

  it('describes the original error, because a wrapper can quote private values', () => {
    const cause = Object.assign(new Error('relation does not exist'), { code: '42P01' });
    const wrapper = new Error('Failed query: insert ... params: octo-org/private', { cause });
    expect(describeError(wrapper)).toEqual({
      name: 'Error',
      code: '42P01',
      message: 'relation does not exist',
    });
  });

  it('survives an error that is its own cause', () => {
    const error = new Error('loop');
    error.cause = error;
    expect(describeError(error).message).toBeTypeOf('string');
  });

  it('never prints something that is not an error', () => {
    expect(JSON.stringify(describeError('secret'))).not.toContain('secret');
  });
});
