for (const key of ["DATABASE_URL", "DIRECT_URL"] as const) {
  const value = process.env[key];

  if (!value) {
    console.log(`${key}: NOT SET`);
    continue;
  }

  console.log(`${key}: ${new URL(value).hostname}`);
}
