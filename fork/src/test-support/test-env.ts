/** Tests run against React's development build, the only one that exports `act`. */
process.env.NODE_ENV = "test";

/**
 * Tests never read a config directory from the environment: a fixture sets the one it needs, and an exported
 * GLOOMBERB_HOME (a developer's profile, or a shell testing the app) made the CLI write there instead, so a
 * dozen portfolio and watchlist tests failed on config that the fixture's directory never received.
 */
delete process.env.GLOOMBERB_HOME;

/** Tests never send crash reports or usage counts. */
process.env.GLOOMBERB_NO_TELEMETRY = "1";
process.env.DO_NOT_TRACK = "1";
