process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL
  || 'postgresql://counteros:counteros@127.0.0.1:55432/counteros';
process.env.DATABASE_URL = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'counteros-test-jwt-secret';
