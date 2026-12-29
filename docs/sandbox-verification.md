# How the sandbox's network gate is verified

A sandbox runs an agent in a container without a network. This page says what is promised about the traffic that still
leaves it, how each promise is checked, and what is only trusted. [architecture.md](architecture.md) describes how
sandboxes work, and [security.md](security.md) what they protect against.

**The goal in one sentence:** every connection that leaves the sandbox was allowed by you at that moment.

"You" means your rules and answers, as MDE sends them.

## The parts

```mermaid
flowchart LR
  subgraph BOX["Empty network: nothing here can reach the internet"]
    AGENT["agent"]
    WEB["web helper<br/>Go, tested"]
    MODEL["model helper<br/>Go, tested<br/>adds your model key"]
  end
  MDE["MDE<br/>your rules and answers"]
  GATE["GATE<br/>SPARK, proved"]
  EDGE["network calls<br/>gate-net.adb, gate_net.c<br/>tested and read"]
  OUT["DNS, allowed hosts,<br/>model endpoints"]
  AGENT --> WEB & MODEL -->|"may I connect to …?"| GATE
  MDE <-->|"rules, questions, log"| GATE
  GATE --> EDGE ==> OUT
```

The **gate** ([`sandbox/gate`](../sandbox/gate)) is the only part with a network. It decides about every connection and
carries its bytes. The helpers ([`sandbox/proxy`](../sandbox/proxy)) speak HTTP with the agent and have no network
either, so a mistake in them cannot open a connection the gate does not permit.

The gate is written in SPARK, a part of Ada. Its prover, GNATprove, shows that a statement about the code holds for
every possible input, not only for those a test tries.

## What is proved about the gate

1. **Nothing without permission.** The gate opens a connection only if an allow rule matches the host and port, you
   said yes to this request, or it is the model helper calling a model endpoint you configured.
2. **Deny always wins.** If a deny rule matches the host and port, no connection to it is opened, whatever else
   allows it.
3. **Local addresses stay closed.** A connection the gate makes directly never goes to a local or private address,
   unless the matching rule says `private` or it is a model endpoint you configured. The gate connects only to an
   address it has just checked. If a name has several addresses and one is local, the whole name is refused.
4. **One yes, one connection.** A yes opens at most one connection, only for the request you were asked about, only
   to that host and port, and only before its time runs out. No answer means no.
5. **Model hosts are reserved.** The web helper cannot connect to a model host, even with an allow rule, unless you
   turned on Direct model access.
6. **Block means stop.** Once the gate has handled Block, or a change that takes a permission away, it closes every
   open connection, cancels every open question and sends nothing more for them.
7. **Silence means stop.** The gate sends nothing once 30 seconds have passed without a sign of life from MDE.
8. **The upload limit is exact.** The gate never sends a byte beyond the limit. It counts everything it writes to a
   connection, encryption included. The count starts again when the gate restarts.
9. **No early name lookups.** The gate looks up a name only after the connection is permitted, because a lookup
   already sends the name out.
10. **Only MDE changes the rules.** Nothing that arrives from the agent or the helpers can add a permission, answer a
    question or raise the limit.
11. **Nothing leaves unseen.** Every connection is written to the network log before its first byte is sent.
12. **It does not crash, and it is not just always "no".** No input can cause a run-time error, and the decision is
    "yes" exactly when these rules permit it.
13. **The upstream proxy gets only what it needs.** If you set one, the gate asks it for exactly the host and port that
    were permitted, and sends it nothing else until it agrees. The proxy looks up the name itself, so promise 3 does not
    cover these connections.

## What is tested, but not proved

- The agent container has no network and no other way out. Checked with escape attempts in a real sandbox, and in
  short form at every start, together with Docker's system call filter.
- The few functions where the gate touches the network, the clock and its sockets do what their descriptions say.
- The helpers handle web requests correctly. The model helper sends your key only to its own endpoint, and asks you
  before using it for anything but model requests. The gate cannot see that difference.
- An allowed connection really works, and Block takes effect promptly.
- The definitions mean the right thing, for example which addresses are local. A second version of the rules has to
  give the same answers to random questions.

## What is trusted

- **Below the gate:** Linux, Docker, the processor, the Ada compiler and its run-time library, and the SPARK prover.
- **Around the gate:** MDE itself. It must show the right host on the card and pass on your answer unchanged.
- **Name lookups (DNS):** the gate connects to the address DNS gives it and cannot tell if DNS lied.
- **Your upstream proxy, if you set one:** it looks up names itself, so promise 3 does not cover connections through
  it. This is an accepted risk.

## What is not promised

- Rules go by the name that is asked for, not by the server behind it. Denying `bad.example` does not deny its IP
  address. That address still needs its own permission. The same goes for model hosts (5).
- That data is safe with a host you allowed, model endpoints included.
- Which website is behind an address. Many sites share servers, and the gate cannot read encrypted traffic.
- That nobody can learn anything from the timing or size of allowed traffic.
- Safety after a break-out from the container through a bug in Linux or Docker.
- Anything outside the sandbox: links you click, code you run after Bring back, or requests MDE sends itself. For the
  tool reviewer, the gate only approves and counts what MDE says it will send.

## Where each promise is

The statements are in [`gate-promises.ads`](../sandbox/gate/src/gate-promises.ads), unless another file is named. In
each one, `Pre` says when it applies and `Post` what then always holds.

| Promise | SPARK statements |
|---|---|
| 1 Permission | `Nothing_Without_Permission`, `Every_Use_Is_Permitted` |
| 2 Deny wins | `Deny_Always_Wins`, `Every_Use_Is_Permitted` |
| 3 Local addresses | `Local_Addresses_Stay_Closed`, `One_Local_Address_Closes_The_Name` |
| 4 One yes | `Connect` in [`gate-net.ads`](../sandbox/gate/src/gate-net.ads), `Take_Answer` in [`gate-core.ads`](../sandbox/gate/src/gate-core.ads) |
| 5 Model hosts | `Model_Hosts_Are_Reserved`, `Model_Helper_Reaches_Only_Models` |
| 6 Block, changed rules | `Handle` in [`gate-link.ads`](../sandbox/gate/src/gate-link.ads), `Revoke` and `Apply_Rules` in [`gate-core.ads`](../sandbox/gate/src/gate-core.ads), `Kept_Connections_Are_Still_Permitted` |
| 7 Silence | `Silence_Means_Stop`, `Pass_Time` in [`gate-core.ads`](../sandbox/gate/src/gate-core.ads) |
| 8 Upload limit | `The_Upload_Limit_Is_Exact` |
| 9 Lookups | `No_Early_Lookups` |
| 10 Only MDE | `Handle` in [`gate-link.ads`](../sandbox/gate/src/gate-link.ads), `Only_MDE_Could_Do_More` in [`gate-state.ads`](../sandbox/gate/src/gate-state.ads) |
| 11 Log | `Nothing_Leaves_Unseen`, `Append` in [`gate-log.ads`](../sandbox/gate/src/gate-log.ads) |
| 12 No crash, not always "no" | `Allowed_Hosts_Are_Allowed`, `Decide` in [`gate-decisions.ads`](../sandbox/gate/src/gate-decisions.ads) |
| 13 Upstream proxy | `The_Proxy_Has_To_Agree`, `The_Proxy_Is_Asked_For_That_Host` |

They are only as good as the words they use. To check that they say what is meant, read these:

- [`gate-rules.ads`](../sandbox/gate/src/gate-rules.ads): what the rules mean, above all `Is_Permitted`.
- [`gate-addresses.ads`](../sandbox/gate/src/gate-addresses.ads): which addresses are local.
- [`gate-state.ads`](../sandbox/gate/src/gate-state.ads): when the network may be used (`May_Look_Up`, `May_Open`,
  `May_Send`, `May_Ask_Proxy`).
- [`gate-net.ads`](../sandbox/gate/src/gate-net.ads): **everything that is assumed.** `Pre` is what the gate has to
  prove before each network call, `Post` is what the call is trusted to do. `gate-net.adb` and `gate_net.c`, about 500
  lines, have to keep it.

## How it is checked

| Check | What it shows | Where |
|---|---|---|
| Proof | The promises and the contracts of all other subprograms hold, and there are no run-time errors. | `npm run gate -- prove` |
| Mistakes made on purpose | The proof notices what it should: each mistake, such as a forgotten deny rule, must fail at the place named for it. | `npm run gate -- breaks`, [`breaks.mjs`](../sandbox/gate/breaks.mjs) |
| Random questions | The definitions mean the right thing: a second version of the rules, in Go and written differently, gives the same answers. | `npm run gate -- test`, [`rules_test.go`](../sandbox/proxy/rules_test.go) |
| Real connections | The finished program with its network calls does what it should: questions, Block, silence, the upload limit, wrong DNS answers, an upstream proxy, damaged messages, many requests at once. | `npm run gate -- test`, [`gate_test.go`](../sandbox/proxy/gate_test.go), [`gate_names_test.go`](../sandbox/proxy/gate_names_test.go) |
| Helpers | They ask the gate for the right host, pass its no on, and send the model key only where it belongs. | `go test ./...` in `sandbox/proxy` |
| Escape attempts | In real containers the agent finds no way around the gate. | [`sandbox-live.test.ts`](../test/sandbox-live.test.ts) |
| Every start | The containers are the ones MDE made, and the agent's network leads nowhere. | [`isolation.ts`](../src/main/sandbox/isolation.ts) |

`npm run gate` runs the first four. It also fails when

- anything is left unproved, or a promise or file is missing from the prover's report (the prover says nothing about
  code it leaves out);
- code outside `gate-net.adb` turns the proof off, assumes something or calls C.

The prover's limits are counted in steps, not in seconds, so a slow computer gets the same result.

On GitHub, [`gate.yml`](../.github/workflows/gate.yml) runs `npm run gate` when the gate, the helpers or their scripts
change, and before every release, which waits for it. It also runs the tests on ARM.
[`ci.yml`](../.github/workflows/ci.yml) runs the helpers' tests and the escape attempts on every push.

## Running it yourself

`npm run gate` needs Docker on x86-64 Linux (WSL works) and downloads about 1 GB of tools the first time. It takes about
8 minutes with 20 cores. `npm run gate -- test` alone takes less than a minute. The README says how to run the
[live sandbox tests](../README.md#sandboxes-optional).

## Changing the gate

- **A promise, a definition or an assumption** changes what is verified. The maintainer approves every such change, and
  this page changes with it. That includes any new contract in `gate-net.ads`.
- **A new promise** needs a statement in `gate-promises.ads` or a contract, a row in the table above, and a mistake in
  `breaks.mjs` that breaks it.
- **A changed rule** changes `rules_test.go` too. Write it there from its meaning, not from the SPARK code.
- **`gate-net.adb` and `gate_net.c`** are not proved. Keep them small, and read them against `gate-net.ads`.
- The project file names no main program on purpose. With one, the prover leaves out files that the program does not
  use, and those are the promises.

## Decisions

- **Unusual IPv6 addresses stay as they are** (2026-12-29). A few old ranges that are not on the public internet, such
  as `fec0::/10`, count as public, so for them promise 3 does not ask for `private`. They still need a permission like
  any other host. Counting everything outside `2000::/3` as local was considered and not done.

- **Only the exact name you allowed is looked up** (2026-12-28). A short name such as `wiki` is no longer extended by
  the computer's DNS search list, so such hosts need their full name. `host.docker.internal` keeps working.

- **A deny rule also stops the model connection** (2026-12-28). A broad deny rule that covers a model host stops that
  model from working, so MDE warns when such a rule is saved.
