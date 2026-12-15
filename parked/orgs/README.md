# Parked: organizations as first built

Taken out of the identity app on 2 December 2026 (PLAN.md §24.5.4), when every account became
personal. Not used by any program. PLAN.md §24.5.9 (Part D) takes from here what still fits:

- `orgs.mote`: verifying a domain (the `_os` TXT record, checked through two DNS-over-HTTPS
  resolvers, and the development stand-in `DevDns`), the domain chain's entry 0, invitations
  signed by an owner's identity key, policies.
- `orgpage.mote`: the owner's and member's screens.
- `orgs.mjs`: the browser test of the flow.

What does not carry over: an invited person signing up *as* `name@company.com`, the organization
signing members' handles, and policies on the account itself. In Part D a member keeps their
personal account and is handed a mailbox (SCOPE-2026-12-OSID.md §8.3).
