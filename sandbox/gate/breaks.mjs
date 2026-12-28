// Mistakes made on purpose, to see that the proof notices them. Each one edits the source and names where the prover
// has to complain: in a promise (sandbox/gate/src/gate-promises.ads) or in the contract of the code that was broken.
// A mistake in the code alone breaks its contract. One made in the definitions as well can only be noticed by a
// promise.
const rules = 'gate-rules.ads'
const decisions = 'gate-decisions.adb'
const onlyAdds = 'gate-decisions.ads'
const hosts = 'gate-hosts.adb'
const reader = 'gate-rule_messages.adb'
const state = 'gate-state.ads'
const core = 'gate-core.adb'
const link = 'gate-link.adb'

export const breaks = [
  {
    name: 'the code forgets the deny rules',
    caughtBy: 'Decide',
    edits: [[decisions, 'if Is_Denied (R, Q) then', 'if False then']],
  },
  {
    name: 'the code and the definition forget the deny rules',
    caughtBy: 'Deny_Always_Wins',
    edits: [
      [decisions, 'if Is_Denied (R, Q) then', 'if False then'],
      [rules, '(not Is_Denied (R, Q)\n      and then', '(True\n      and then'],
    ],
  },
  {
    name: 'every host is allowed',
    caughtBy: 'Nothing_Without_Permission',
    edits: [
      [decisions, 'if Said_Yes then\n         return (Verdict => Allow', 'if True then\n         return (Verdict => Allow'],
      [rules, 'and then (Has_Allow_Rule (R, Q) or else Said_Yes)', 'and then (Has_Allow_Rule (R, Q) or else True)'],
    ],
  },
  {
    name: 'an allow rule opens a model host',
    caughtBy: 'Model_Hosts_Are_Reserved',
    edits: [
      [decisions, 'if not R.Direct and then Is_Model_Host (R, Q) then', 'if False then'],
      [rules, '(R.Direct or else not Is_Model_Host (R, Q))', 'True'],
    ],
  },
  {
    name: 'a yes sends the model helper anywhere',
    caughtBy: 'Model_Helper_Reaches_Only_Models',
    edits: [
      [decisions, 'if not Is_Model_Endpoint (R, Q) then', 'if not Is_Model_Endpoint (R, Q) and then not Said_Yes then'],
      [rules, 'when Model => Is_Model_Endpoint (R, Q) and then (Said_Yes or else not Q.Must_Ask)',
        'when Model => Said_Yes or else (Is_Model_Endpoint (R, Q) and then not Q.Must_Ask)'],
    ],
  },
  {
    name: 'every allow rule reaches local addresses',
    caughtBy: 'Local_Addresses_Stay_Closed',
    edits: [
      [decisions, 'May_Be_Local => R.Allow.Items (I).May_Be_Local', 'May_Be_Local => True'],
      [rules, 'R.Allow.Items (I).May_Be_Local\n        and then Matches', 'Matches'],
    ],
  },
  {
    name: 'local addresses are not checked',
    caughtBy: 'Local_Addresses_Stay_Closed',
    edits: [[rules, 'or else not Is_Local (To))', 'or else True)']],
  },
  {
    name: 'connections stay open under a new deny rule',
    caughtBy: 'Kept_Connections_Are_Still_Permitted',
    edits: [[onlyAdds, 'and then Same (Old_Rules.Deny, New_Rules.Deny)', '']],
  },
  {
    name: 'connections stay open when direct model access ends',
    caughtBy: 'Kept_Connections_Are_Still_Permitted',
    edits: [[onlyAdds, '(if Old_Rules.Direct then New_Rules.Direct)', 'True']],
  },
  {
    name: 'connections stay open when an upstream proxy is set',
    caughtBy: 'Kept_Connections_Are_Still_Permitted',
    edits: [[onlyAdds, 'and then Same (Old_Rules.Upstream, New_Rules.Upstream)', '']],
  },
  {
    name: 'a new rule hides the one for local hosts',
    caughtBy: 'Kept_Connections_Are_Still_Permitted',
    edits: [[onlyAdds, '(for all K in 1 .. I =>', '(for all K in I .. I =>']],
  },
  {
    name: 'the gate always says no',
    caughtBy: 'Allowed_Hosts_Are_Allowed',
    edits: [
      [decisions, 'if Matches (R.Allow.Items (I), Q) then', 'if Said_Yes and then Matches (R.Allow.Items (I), Q) then'],
      [decisions, 'pragma Loop_Invariant (for all J in 1 .. I => not Matches (R.Allow.Items (J), Q));',
        'pragma Loop_Invariant (if Said_Yes then (for all J in 1 .. I => not Matches (R.Allow.Items (J), Q)));'],
      [rules, 'and then (Has_Allow_Rule (R, Q) or else Said_Yes)', 'and then Said_Yes'],
    ],
  },
  {
    name: 'an address is taken without writing it out again',
    caughtBy: 'Address_In',
    edits: [[hosts, 'if Result.Found and then Same (Image (Result.Value), Host) then', 'if Result.Found then']],
  },
  {
    name: 'deny rules land in the allow list',
    caughtBy: 'Add_Rule',
    edits: [[reader, 'case M (2) is\n         when Allow_List =>', 'case (if M (2) = Deny_List then Allow_List else M (2)) is\n         when Allow_List =>']],
  },
  {
    name: 'every rule may be local',
    caughtBy: 'Read_Rule',
    edits: [[reader, 'May_Be_Local => (M (3) and 1) = 1)', 'May_Be_Local => True)']],
  },
  {
    name: 'rules the gate does not take come into force',
    caughtBy: 'Take',
    edits: [[reader, '(if not D.Bad and then Is_Valid (D.Rules) then', '(if not D.Bad then']],
  },
  {
    name: 'one rule too many',
    caughtBy: 'Add_Rule',
    edits: [[reader, 'if D.Rules.Deny.Count = Max_Rules then', 'if False then']],
  },
  // Connections, time, bytes and the log.
  {
    name: 'Block leaves open connections alone',
    caughtBy: 'Revoke',
    edits: [[core, 'when Relaying            => Finish (R, S, C, None, Abort_It => True);', 'when Relaying            => null;']],
  },
  {
    name: 'the Block message does nothing',
    caughtBy: 'Handle',
    edits: [[link, 'if not Lost then\n               Revoke (R, S);', 'if not Lost then']],
  },
  {
    name: 'new rules leave everything open',
    caughtBy: 'Apply_Rules',
    edits: [[core, 'if not Keep then\n         Revoke (R, S);', 'if not Keep then\n         null;']],
  },
  {
    name: 'bytes go out without a look at the clock',
    caughtBy: 'Send_Up',
    edits: [[core, 'Read_Clock (S.Now);\n      if not Is_In_Force (S) then\n         return;   --', 'if not Is_In_Force (S) then\n         return;   --']],
  },
  {
    name: 'bytes go out after the silence',
    caughtBy: 'Send_Up',
    edits: [[core, 'if not Is_In_Force (S) then\n         return;   --', 'if not S.In_Force then\n         return;   --']],
  },
  {
    name: 'silence may last a minute',
    caughtBy: 'Silence_Means_Stop',
    edits: [[state, 'Lease : constant Time := 30_000;', 'Lease : constant Time := 60_000;']],
  },
  {
    name: 'a sign of life brings rules back after the silence',
    caughtBy: 'Keep_Alive',
    edits: [[core, 'if Is_In_Force (S) and then R.Revision = Revision then', 'if S.In_Force and then R.Revision = Revision then']],
  },
  {
    name: 'more is sent than the limit leaves',
    caughtBy: 'Send_Up',
    edits: [[core, 'Size := Up.Last - Up.First + 1;\n      if Unsigned_64 (Size) > Upload_Left (R, S) then', 'Size := Up.Last - Up.First + 1;\n      if False then']],
  },
  {
    name: 'the limit counts from zero for every connection',
    caughtBy: 'The_Upload_Limit_Is_Exact',
    edits: [[state, 'else R.Upload_Limit - S.Uploaded);', 'else R.Upload_Limit);']],
  },
  {
    name: 'what the tool reviewer sends is not counted',
    caughtBy: 'Take_Reviewer_Request',
    edits: [[core, 'S.Uploaded := S.Uploaded + Size;', 'null;']],
  },
  {
    name: 'a connection is opened that is not in the log',
    caughtBy: 'Try_Next',
    edits: [[core, 'or else not Is_Logged (S.Log, S.Connections (C))', '']],
  },
  {
    name: 'the log is no condition for a connection',
    caughtBy: 'Nothing_Leaves_Unseen',
    edits: [[state, 'and then Is_Logged (S.Log, S.Connections (C)));', ');']],
  },
  {
    name: 'an event replaces one that MDE was not sent',
    caughtBy: 'Append',
    edits: [['gate-log.ads', '(Unread (L) <= Capacity - Count and then', '(Unread (L) <= Capacity and then']],
  },
  {
    name: 'a yes counts for whatever question is open',
    caughtBy: 'Take_Answer',
    edits: [[core, 'S.Connections (C).Phase = Asking and then S.Connections (C).ID = ID', 'S.Connections (C).Phase = Asking']],
  },
  {
    name: 'a yes counts after its time ran out',
    caughtBy: 'Take_Answer',
    edits: [[core, 'and then S.Now < S.Connections (C).Deadline\n         then', 'then']],
  },
  {
    name: 'every answer is a yes',
    caughtBy: 'Handle_Answer',
    edits: [[link, 'Take_Answer (R, S, U64 (M, 2), M (10) = 1, Taken);', 'Take_Answer (R, S, U64 (M, 2), True, Taken);']],
  },
  {
    name: 'a new request comes with a yes',
    caughtBy: 'Begin_Request',
    edits: [[core, 'S.Connections (C).Said_Yes := False;\n      S.Connections (C).Request := Q;', 'S.Connections (C).Said_Yes := True;\n      S.Connections (C).Request := Q;']],
  },
  {
    name: 'the same request opens a second connection',
    caughtBy: 'Finish',
    edits: [[core, 'S.Connections (C).Phase := Ending;\n      Note_End (R, S, C);', 'S.Connections (C).Phase := Asking;']],
  },
  {
    name: 'the web helper can pass for the model helper',
    caughtBy: 'Read_Open',
    edits: [['gate-open_messages.adb', 'Result := Good;', 'Result := Good;\n         Q.From := Model;']],
  },
  // Names and the upstream proxy.
  {
    name: 'a name is looked up before the person answered',
    caughtBy: 'Ask_Kind',
    edits: [[core, 'if May_Look_Up (R, S, C) then', 'if True then']],
  },
  {
    name: 'a lookup needs no permission',
    caughtBy: 'No_Early_Lookups',
    edits: [[state, 'and then S.Connections (C).Phase = Looking_Up\n      and then Is_Permitted (R, S.Connections (C).Request, S.Connections (C).Said_Yes)', 'and then S.Connections (C).Phase = Looking_Up']],
  },
  {
    name: 'with an upstream proxy the host is looked up too',
    caughtBy: 'No_Early_Lookups',
    edits: [[state, '(if C.Via_Proxy then R.Upstream.Server.Host else C.Request.Host)', '(C.Request.Host)']],
  },
  {
    name: 'one local address of several does not matter',
    caughtBy: 'One_Local_Address_Closes_The_Name',
    edits: [[state, 'and then (if Some_Local then May_Be_Local (R, Q))', '']],
  },
  {
    name: 'a local address goes unnoticed when the list is full',
    caughtBy: 'Add',
    edits: [['gate-dns.adb', 'L.Some_Local := L.Some_Local or else Is_Local (A);', 'L.Some_Local := L.Some_Local or else (Is_Local (A) and then L.Count < Max_Addresses);']],
  },
  {
    name: 'an answer to another question counts',
    caughtBy: 'Read_Answer',
    edits: [['gate-dns.adb', 'or else (for some I in Header + 1 .. Question_End => M (I) /= Q.Data (I))', '']],
  },
  {
    name: 'an address is opened that the rules were not asked about',
    caughtBy: 'Try_Next',
    edits: [[core, 'or else not Is_Allowed (R, S.Connections (C))', '']],
  },
  {
    name: 'the next address is opened although one was reached',
    caughtBy: 'Serve_Remote',
    edits: [[core, 'if not Connected then\n               Close', 'if Connected then\n               Close']],
  },
  {
    name: 'a refused tunnel is used all the same',
    caughtBy: 'Hear_Proxy',
    edits: [[core, 'S.Connections (C).Is_Granted := True;\n         Start_Relaying', 'Start_Relaying']],
  },
  {
    name: 'the proxy need not agree',
    caughtBy: 'The_Proxy_Has_To_Agree',
    edits: [[state, 'and then (if S.Connections (C).Via_Proxy then S.Connections (C).Is_Granted)', '']],
  },
  {
    name: 'the proxy is asked for port 443, whatever was permitted',
    caughtBy: 'Ask_Proxy',
    edits: [[core, 'Tunnel_Request (R.Upstream, S.Connections (C).Request.Host, S.Connections (C).Request.Port);', 'Tunnel_Request (R.Upstream, S.Connections (C).Request.Host, 443);']],
  },
  {
    name: 'any answer of the proxy is a yes',
    caughtBy: 'Read_Reply',
    edits: [['gate-tunnels.adb', 'if Says_Yes (M) then', 'if M (1) = Character\'Pos (\'H\') then']],
  },
]
