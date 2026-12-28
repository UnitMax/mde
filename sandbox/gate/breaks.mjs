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
    edits: [[core, 'if not (Is_In_Force (S) and then Only_Adds (R, New_Rules)) then\n         Revoke (R, S);', 'if not (Is_In_Force (S) and then Only_Adds (R, New_Rules)) then\n         null;']],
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
    edits: [[core, 'if Unsigned_64 (Size) > Upload_Left (R, S) then', 'if False then']],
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
    name: 'a connection is opened before it is in the log',
    caughtBy: 'Open_Connection',
    edits: [[core, 'Log_Connection (S.Log, S.Connections (C), S.Now, Allow_Event, None);', 'null;']],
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
]
