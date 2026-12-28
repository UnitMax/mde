// Mistakes made on purpose, to see that the proof notices them. Each one edits the source and names where the prover
// has to complain: in a promise (sandbox/gate/src/gate-promises.ads) or in the contract of the code that was broken.
// A mistake in the code alone breaks its contract. One made in the definitions as well can only be noticed by a
// promise.
const rules = 'gate-rules.ads'
const decisions = 'gate-decisions.adb'
const onlyAdds = 'gate-decisions.ads'
const hosts = 'gate-hosts.adb'
const reader = 'gate-rule_messages.adb'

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
]
