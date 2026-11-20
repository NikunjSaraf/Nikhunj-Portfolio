module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      2,
      'always',
      ['web', 'gateway', 'ai', 'contracts', 'infra', 'ci', 'data', 'docs', 'deps', 'repo'],
    ],
    'subject-case': [0],
  },
};
