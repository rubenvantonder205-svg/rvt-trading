// Contract ids each Deriv bot has opened on the shared demo account.
// A bot adopts a portfolio contract only when a buy reply was lost. The other
// bot's id is skipped, so one open trade does not become the other's position.
// With no claims recorded, the check changes nothing.

export function createClaims() {
  const owners = new Map();
  return {
    claim(botId, contractId) {
      const id = Number(contractId);
      if (!botId || !Number.isFinite(id)) return;
      owners.set(id, botId);
    },
    release(contractId) {
      owners.delete(Number(contractId));
    },
    foreign(botId, contractId) {
      const owner = owners.get(Number(contractId));
      return owner != null && owner !== botId;
    },
  };
}
