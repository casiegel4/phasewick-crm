// Fictional sample data only. Every person, agency, partner, vehicle and number below is made up.
// Dates are stored as offsets from the day the data is loaded, so the demo always looks current.
window.IQ_SEED = function (d, h) {
  "use strict";
  let n = 0;
  const lid = () => "l" + (++n);
  const log = (rows) => rows.map(([days, type, by, text]) => ({ id: lid(), d: d(days), type, by, text }));
  const hist = (rows) => rows.map(([days, by, text]) => ({ d: d(days), by, text }));

  const team = [
    { id: "JM", name: "Jordan Miles", role: "Capture lead" },
    { id: "AP", name: "Avery Patel", role: "Proposal manager" },
    { id: "RL", name: "Riley Lin", role: "Partnerships" },
    { id: "TC", name: "Taylor Cruz", role: "Contracts and operations" }
  ];

  const pursuits = [
    { id: "o1", title: "Enterprise Service Desk Modernization", agency: "Department of Sample Services", solicitation: "SAMPLE-0001", naics: "541512",
      type: "RFP", setAside: "Small Business", role: "Sub", route: "Partner vehicle", vehicle: "Example Enterprise IT IDIQ", prime: "p1",
      partners: ["p1", "p4"], contacts: ["k1", "k11"], stage: "Proposal", owner: "AP", priority: "High", due: d(11), bid: "Bid", bidReason: "",
      incumbent: "Placeholder Incumbent Inc.", notes: "Tiered service desk with a self-service portal. Our share is field support and the knowledge base.", created: d(-34), closed: "",
      history: hist([[-6, "AP", "Stage moved from Capture to Proposal."], [-18, "JM", "Bid decision: Bid. Teaming confirmed with Example Prime Systems."], [-34, "JM", "Created from industry day notes."]]) },
    { id: "o2", title: "Program Management Support Services", agency: "Federal Example Administration", solicitation: "SAMPLE-0002", naics: "541611",
      type: "Draft RFP", setAside: "SDVOSB", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: ["p2"], contacts: ["k2"], stage: "Capture", owner: "JM", priority: "High", due: d(18), bid: "Bid", bidReason: "",
      incumbent: "None (new requirement)", notes: "Draft RFP comments are due before the final release. Mentor team supports past performance.", created: d(-27), closed: "",
      history: hist([[-5, "JM", "Met with the program office to review the timeline."], [-25, "JM", "Bid decision: Bid."], [-27, "JM", "Created from draft RFP notice."]]) },
    { id: "o3", title: "Data Analytics Platform Upgrade", agency: "Office of Demo Programs", solicitation: "SAMPLE-0003", naics: "541519",
      type: "RFI", setAside: "Full and Open", role: "Sub", route: "Open market", vehicle: "", prime: "",
      partners: ["p3"], contacts: ["k3", "k9"], stage: "Qualifying", owner: "RL", priority: "Medium", due: d(25), bid: "Pending", bidReason: "",
      incumbent: "Unknown", notes: "Large scope. Considering a sub role under a larger prime.", created: d(-21), closed: "",
      history: hist([[-9, "RL", "Shared the RFI with Placeholder Analytics Co. for input."], [-21, "RL", "Created from RFI notice."]]) },
    { id: "o4", title: "Facilities IT Refresh", agency: "Placeholder Logistics Command", solicitation: "SAMPLE-0004", naics: "541512",
      type: "RFP", setAside: "Small Business", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: ["p4"], contacts: ["k4", "k17"], stage: "Submitted", owner: "TC", priority: "Medium", due: d(-8), bid: "Bid", bidReason: "",
      incumbent: "Example Legacy Corp.", notes: "Submitted on time. Clarification questions expected this week.", created: d(-52), closed: "",
      history: hist([[-8, "TC", "Stage moved from Proposal to Submitted."], [-36, "TC", "Site walk completed."], [-52, "TC", "Created from RFP release."]]) },
    { id: "o5", title: "Training and Curriculum Development", agency: "Bureau of Illustrative Affairs", solicitation: "SAMPLE-0005", naics: "611430",
      type: "RFP", setAside: "SDVOSB", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: ["p6"], contacts: ["k8", "k15"], stage: "Proposal", owner: "AP", priority: "High", due: d(7), bid: "Bid", bidReason: "",
      incumbent: "None (new requirement)", notes: "Partner brings the instructional design team. Still need final learner counts from the customer.", created: d(-40), closed: "",
      history: hist([[-4, "AP", "Draft technical volume shared with Sample Learning Studio."], [-20, "AP", "Stage moved from Capture to Proposal."]]) },
    { id: "o6", title: "Records Digitization Services", agency: "Department of Sample Services", solicitation: "SAMPLE-0006", naics: "541611",
      type: "Sources Sought", setAside: "VOSB", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: [], contacts: ["k1", "k7"], stage: "Identified", owner: "JM", priority: "Medium", due: d(14), bid: "Pending", bidReason: "",
      incumbent: "Unknown", notes: "Short capability statement response.", created: d(-11), closed: "",
      history: hist([[-11, "JM", "Created from sources sought notice."]]) },
    { id: "o7", title: "Radio Systems Sustainment", agency: "Example Field Communications Office", solicitation: "SAMPLE-0007", naics: "541330",
      type: "Draft RFP", setAside: "SDVOSB", role: "Sub", route: "Partner vehicle", vehicle: "Sample Communications BPA", prime: "p1",
      partners: ["p1"], contacts: ["k10", "k11"], stage: "Capture", owner: "JM", priority: "High", due: d(32), bid: "Bid", bidReason: "",
      incumbent: "Our team (current task order)", notes: "Follow-on to the radio network sustainment task order. Customer wants faster depot turnaround.", created: d(-30), closed: "",
      history: hist([[-12, "JM", "Stage moved from Qualifying to Capture."], [-30, "JM", "Created as the recompete for SAMPLE-TO-0104."]]) },
    { id: "o8", title: "RF Site Survey Support", agency: "Placeholder Logistics Command", solicitation: "SAMPLE-0008", naics: "541330",
      type: "Sources Sought", setAside: "Small Business", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: ["p4"], contacts: ["k4"], stage: "Identified", owner: "TC", priority: "Low", due: d(20), bid: "Pending", bidReason: "",
      incumbent: "Unknown", notes: "Came up during the facilities site walk. Small scope, could lead to a follow-on.", created: d(-7), closed: "",
      history: hist([[-7, "TC", "Created from sources sought notice."]]) },
    { id: "o9", title: "Prototype Field Data Hub", agency: "Office of Demo Programs", solicitation: "SAMPLE-0009", naics: "541715",
      type: "OTA call", setAside: "Not applicable", role: "Sub", route: "OTA consortium", vehicle: "Example Prototype Consortium (OTA)", prime: "",
      partners: ["p7", "p3"], contacts: ["k9", "k14"], stage: "Qualifying", owner: "RL", priority: "Medium", due: d(16), bid: "Pending", bidReason: "",
      incumbent: "None (prototype)", notes: "White paper first, then a pitch if selected.", created: d(-14), closed: "",
      history: hist([[-14, "RL", "Created from consortium call notice."]]) },
    { id: "o10", title: "Acquisition Support Services", agency: "Agency for Example Standards", solicitation: "SAMPLE-0010", naics: "541611",
      type: "RFP", setAside: "Small Business", role: "Sub", route: "Partner vehicle", vehicle: "Placeholder Professional Services Schedule", prime: "p2",
      partners: ["p2"], contacts: ["k6", "k12"], stage: "Submitted", owner: "AP", priority: "Medium", due: d(-4), bid: "Bid", bidReason: "",
      incumbent: "Unknown", notes: "Orals expected if shortlisted.", created: d(-45), closed: "",
      history: hist([[-4, "AP", "Stage moved from Proposal to Submitted."], [-45, "AP", "Created from RFP release."]]) },
    { id: "o17", title: "Mobile Field Inspection App", agency: "Department of Sample Services", solicitation: "SAMPLE-0017", naics: "541511",
      type: "RFI", setAside: "Small Business", role: "Prime", route: "Open market", vehicle: "", prime: "",
      partners: [], contacts: ["k7"], stage: "Identified", owner: "AP", priority: "Low", due: d(22), bid: "Pending", bidReason: "",
      incumbent: "Unknown", notes: "RFI response in progress.", created: d(-6), closed: "",
      history: hist([[-6, "AP", "Created from RFI notice."]]) },
    { id: "o18", title: "Grants Management System Support", agency: "Federal Example Administration", solicitation: "SAMPLE-0018", naics: "541519",
      type: "Sources Sought", setAside: "Small Business", role: "Sub", route: "Open market", vehicle: "", prime: "",
      partners: ["p3"], contacts: ["k2"], stage: "Qualifying", owner: "RL", priority: "Medium", due: d(27), bid: "Pending", bidReason: "",
      incumbent: "Example Legacy Corp.", notes: "Need a partner with grants platform experience.", created: d(-13), closed: "",
      history: hist([[-13, "RL", "Created from sources sought notice."]]) },
    { id: "o11", title: "Systems Engineering Support", agency: "Bureau of Illustrative Affairs", solicitation: "SAMPLE-0011", naics: "541330",
      type: "Task order", setAside: "SDVOSB", role: "Sub", route: "Partner vehicle", vehicle: "Demo Engineering Services MAC", prime: "p2",
      partners: ["p2"], contacts: ["k5"], stage: "Won", owner: "RL", priority: "High", due: d(-50), bid: "Bid", bidReason: "",
      incumbent: "None", notes: "Awarded. Kickoff planned with the mentor team.", created: d(-95), closed: d(-24),
      history: hist([[-24, "RL", "Stage moved from Submitted to Won."], [-95, "RL", "Created from task order request."]]) },
    { id: "o12", title: "Satellite Terminal Field Support", agency: "Example Field Communications Office", solicitation: "SAMPLE-0012", naics: "541330",
      type: "Task order", setAside: "Small Business", role: "Sub", route: "Partner vehicle", vehicle: "Sample Communications BPA", prime: "p1",
      partners: ["p1"], contacts: ["k10"], stage: "Won", owner: "TC", priority: "Medium", due: d(-80), bid: "Bid", bidReason: "",
      incumbent: "None", notes: "Task order awarded under the partner's BPA.", created: d(-120), closed: d(-60),
      history: hist([[-60, "TC", "Stage moved from Submitted to Won."]]) },
    { id: "o13", title: "Logistics Dashboard Prototype", agency: "Placeholder Logistics Command", solicitation: "SAMPLE-0013", naics: "541511",
      type: "RFP", setAside: "Small Business", role: "Prime", route: "Own bid", vehicle: "", prime: "",
      partners: ["p3"], contacts: ["k4"], stage: "Lost", owner: "JM", priority: "Low", due: d(-70), bid: "Bid", bidReason: "",
      incumbent: "None", notes: "Lost on schedule risk. Debrief notes filed.", created: d(-110), closed: d(-38),
      history: hist([[-38, "JM", "Stage moved from Submitted to Lost. Debrief requested."]]) },
    { id: "o14", title: "Cloud Migration Advisory", agency: "Office of Demo Programs", solicitation: "SAMPLE-0014", naics: "541512",
      type: "RFI", setAside: "Full and Open", role: "Prime", route: "Open market", vehicle: "", prime: "",
      partners: ["p5"], contacts: ["k9"], stage: "No-bid", owner: "JM", priority: "Low", due: d(5), bid: "No-bid", bidReason: "Scope is too broad for the current bench. Revisit as a sub.",
      incumbent: "Unknown", notes: "", created: d(-30), closed: d(-16),
      history: hist([[-16, "JM", "Bid decision: No-bid. Scope is too broad for the current bench."]]) },
    { id: "o15", title: "Help Desk Surge Support", agency: "Department of Sample Services", solicitation: "SAMPLE-0015", naics: "541513",
      type: "Task order", setAside: "Small Business", role: "Sub", route: "Partner vehicle", vehicle: "Example Enterprise IT IDIQ", prime: "p1",
      partners: ["p1"], contacts: ["k1"], stage: "Won", owner: "AP", priority: "Medium", due: d(-150), bid: "Bid", bidReason: "",
      incumbent: "None", notes: "Short surge task order.", created: d(-170), closed: d(-130),
      history: hist([[-130, "AP", "Stage moved from Submitted to Won."]]) },
    { id: "o16", title: "Survey Analytics Support", agency: "Federal Example Administration", solicitation: "SAMPLE-0016", naics: "541910",
      type: "RFP", setAside: "Small Business", role: "Sub", route: "Open market", vehicle: "", prime: "",
      partners: ["p3"], contacts: ["k2"], stage: "Lost", owner: "RL", priority: "Low", due: d(-120), bid: "Bid", bidReason: "",
      incumbent: "Unknown", notes: "Lost on technical approach.", created: d(-160), closed: d(-95),
      history: hist([[-95, "RL", "Stage moved from Submitted to Lost."]]) }
  ];

  const partners = [
    { id: "p1", name: "Example Prime Systems", type: "Prime", uei: "EXAMPLEUEI01", caps: ["Service desk", "Network operations", "Radio systems"],
      vehicles: ["Example Enterprise IT IDIQ", "Sample Communications BPA"], ta: "Signed", nda: "On file", contact: "k11",
      notes: "Our most frequent prime. Prefers a single point of contact per bid.",
      history: hist([[-18, "JM", "Teaming agreement signed for the service desk bid."], [-130, "AP", "Teamed on the help desk surge task order."]]) },
    { id: "p2", name: "Sample Mentor Group", type: "Mentor", uei: "EXAMPLEUEI02", caps: ["Program management", "Systems engineering", "Acquisition support"],
      vehicles: ["Demo Engineering Services MAC", "Placeholder Professional Services Schedule"], ta: "Signed", nda: "On file", contact: "k12",
      notes: "Mentor relationship covers business development and internal processes.",
      history: hist([[-25, "RL", "Mentor agreement reviewed for another year."]]) },
    { id: "p3", name: "Placeholder Analytics Co.", type: "Sub", uei: "EXAMPLEUEI03", caps: ["Data analytics", "Dashboards"],
      vehicles: [], ta: "In draft", nda: "On file", contact: "k13", notes: "",
      history: hist([[-9, "RL", "Sent teaming agreement draft for review."]]) },
    { id: "p4", name: "Demo Field Services", type: "Sub", uei: "EXAMPLEUEI04", caps: ["Field installs", "RF site surveys"],
      vehicles: [], ta: "Signed", nda: "Requested", contact: "k17", notes: "Strong regional bench of field technicians.",
      history: hist([[-40, "TC", "Signed teaming agreement for the facilities refresh."]]) },
    { id: "p5", name: "Illustrative Cloud Partners", type: "Prime", uei: "EXAMPLEUEI05", caps: ["Cloud platforms", "Migration planning"],
      vehicles: ["Example Enterprise IT IDIQ"], ta: "Expired", nda: "On file", contact: "k18", notes: "",
      history: hist([[-16, "JM", "Agreement lapsed. Holding until a better-fit pursuit comes up."]]) },
    { id: "p6", name: "Sample Learning Studio", type: "Sub", uei: "EXAMPLEUEI06", caps: ["Training", "Curriculum design"],
      vehicles: [], ta: "Signed", nda: "On file", contact: "k15", notes: "",
      history: hist([[-4, "AP", "Reviewing the draft technical volume with their team."]]) },
    { id: "p7", name: "Example Prototype Consortium", type: "Consortium", uei: "EXAMPLEUEI07", caps: ["Prototype projects", "Member network"],
      vehicles: ["Example Prototype Consortium (OTA)"], ta: "Signed", nda: "Not started", contact: "k14", notes: "Membership agreement on file. Calls are posted to members.",
      history: hist([[-14, "RL", "New call posted: Prototype Field Data Hub."]]) },
    { id: "p8", name: "Placeholder Network Group", type: "Sub", uei: "", caps: ["Network operations", "Staffing"],
      vehicles: [], ta: "Not started", nda: "Not started", contact: "k16", notes: "Referred by Example Prime Systems.",
      history: hist([[-5, "JM", "Referred by Example Prime Systems."]]) }
  ];

  const contacts = [
    { id: "k1", name: "Pat Donovan", role: "Contracting officer", org: "Department of Sample Services", kind: "Government", owner: "JM",
      email: "pat.donovan@example.gov", phone: "(555) 010-1201", notes: "Prefers email for scheduling.",
      log: log([[-9, "Email", "JM", "Sent capability statement outline and asked about the page limit."], [-27, "Meeting", "JM", "Industry day follow-up. Discussed service desk timing."], [-45, "Call", "AP", "Intro call."]]) },
    { id: "k2", name: "Robin Castillo", role: "Program manager", org: "Federal Example Administration", kind: "Government", owner: "JM",
      email: "robin.castillo@example.gov", phone: "(555) 010-1202", notes: "",
      log: log([[-1, "Note", "JM", "Heard the final RFP may slip two weeks. Keep comments short."], [-5, "Meeting", "JM", "Reviewed the draft RFP timeline."], [-19, "Email", "JM", "Shared past performance summary."]]) },
    { id: "k3", name: "Terry Lindqvist", role: "Small business specialist", org: "Office of Demo Programs", kind: "Government", owner: "RL",
      email: "terry.lindqvist@example.gov", phone: "(555) 010-1203", notes: "",
      log: log([[-10, "Call", "RL", "Discussed set-aside strategy for the analytics upgrade."], [-12, "Email", "RL", "Sent RFI questions."]]) },
    { id: "k4", name: "Morgan Akers", role: "Program manager", org: "Placeholder Logistics Command", kind: "Government", owner: "TC",
      email: "morgan.akers@example.gov", phone: "(555) 010-1204", notes: "",
      log: log([[-7, "Note", "TC", "Mentioned an upcoming RF survey notice. Logged as a new pursuit."], [-8, "Email", "TC", "Confirmed receipt of the IT refresh proposal."], [-36, "Meeting", "TC", "Site walk for the facilities refresh."]]) },
    { id: "k5", name: "Sasha Whitman", role: "Contract specialist", org: "Bureau of Illustrative Affairs", kind: "Government", owner: "RL",
      email: "sasha.whitman@example.gov", phone: "(555) 010-1205", notes: "",
      log: log([[-12, "Email", "RL", "Sent proposed kickoff dates."], [-24, "Email", "RL", "Award notice for systems engineering support."]]) },
    { id: "k6", name: "Jesse Romano", role: "COR", org: "Agency for Example Standards", kind: "Government", owner: "AP",
      email: "jesse.romano@example.gov", phone: "(555) 010-1206", notes: "",
      log: log([[-13, "Meeting", "AP", "Quarterly check-in on current work."], [-26, "Email", "TC", "Shared monthly status report."]]) },
    { id: "k7", name: "Kelly Ashford", role: "Technical lead", org: "Department of Sample Services", kind: "Government", owner: "JM",
      email: "kelly.ashford@example.gov", phone: "(555) 010-1207", notes: "",
      log: log([[-6, "Call", "JM", "Questions about the mobile inspection RFI."], [-31, "Event", "JM", "Met at vendor outreach day."]]) },
    { id: "k8", name: "Devon Pryor", role: "Program manager", org: "Bureau of Illustrative Affairs", kind: "Government", owner: "AP",
      email: "devon.pryor@example.gov", phone: "(555) 010-1208", notes: "",
      log: log([[-11, "Email", "AP", "Shared curriculum samples."], [-25, "Call", "AP", "Discussed learner counts and formats."]]) },
    { id: "k9", name: "Harper Sloane", role: "Contracting officer", org: "Office of Demo Programs", kind: "Government", owner: "RL",
      email: "harper.sloane@example.gov", phone: "(555) 010-1209", notes: "",
      log: log([[-17, "Email", "RL", "RFI responses posted."], [-28, "Call", "RL", "Clarified the response format."]]) },
    { id: "k10", name: "Rowan Ellery", role: "COR", org: "Example Field Communications Office", kind: "Government", owner: "JM",
      email: "rowan.ellery@example.gov", phone: "(555) 010-1210", notes: "Point of contact for both radio task orders.",
      log: log([[-3, "Call", "JM", "Depot turnaround times and the recompete timeline."], [-22, "Meeting", "TC", "Monthly status review."]]) },
    { id: "k11", name: "Dana Whitfield", role: "Partner BD", org: "Example Prime Systems", kind: "Partner", owner: "JM",
      email: "dana.whitfield@example.com", phone: "(555) 010-1311", notes: "",
      log: log([[-10, "Meeting", "JM", "Teaming kickoff for the service desk bid."], [-18, "Email", "JM", "Countersigned teaming agreement."]]) },
    { id: "k12", name: "Marcus Hale", role: "Partner executive", org: "Sample Mentor Group", kind: "Partner", owner: "RL",
      email: "marcus.hale@example.com", phone: "(555) 010-1312", notes: "",
      log: log([[-25, "Meeting", "RL", "Mentor agreement review meeting."]]) },
    { id: "k13", name: "Priya Raman", role: "Partner BD", org: "Placeholder Analytics Co.", kind: "Partner", owner: "RL",
      email: "priya.raman@example.com", phone: "(555) 010-1313", notes: "",
      log: log([[-2, "Note", "RL", "Their legal team is reviewing. Expect comments early next week."], [-9, "Email", "RL", "Sent teaming agreement draft."]]) },
    { id: "k14", name: "Owen Brandt", role: "Partner BD", org: "Example Prototype Consortium", kind: "Partner", owner: "RL",
      email: "owen.brandt@example.com", phone: "(555) 010-1314", notes: "",
      log: log([[-14, "Email", "RL", "Asked about the white paper template for the new call."]]) },
    { id: "k15", name: "Grace Kim", role: "Partner BD", org: "Sample Learning Studio", kind: "Partner", owner: "AP",
      email: "grace.kim@example.com", phone: "(555) 010-1315", notes: "",
      log: log([[-4, "Email", "AP", "Shared the draft technical volume."], [-19, "Meeting", "AP", "Writing session for the curriculum proposal."]]) },
    { id: "k16", name: "Sam Rivera", role: "Partner BD", org: "Placeholder Network Group", kind: "Partner", owner: "JM",
      email: "sam.rivera@example.com", phone: "(555) 010-1316", notes: "",
      log: log([[-5, "Email", "JM", "Intro email after the referral."]]) },
    { id: "k17", name: "Ethan Brooks", role: "Partner executive", org: "Demo Field Services", kind: "Partner", owner: "TC",
      email: "ethan.brooks@example.com", phone: "(555) 010-1317", notes: "",
      log: log([[-11, "Call", "TC", "Lined up field technicians for the IT refresh."]]) },
    { id: "k18", name: "Lena Ortiz", role: "Partner BD", org: "Illustrative Cloud Partners", kind: "Partner", owner: "JM",
      email: "lena.ortiz@example.com", phone: "(555) 010-1318", notes: "",
      log: log([[-16, "Email", "JM", "Let them know we are passing on the cloud advisory RFI."]]) }
  ];

  const fu = (id, text, type, due, owner, contact, pursuit, done) =>
    ({ id, text, type, due: d(due), owner, contact: contact || "", pursuit: pursuit || "", done: !!done, doneOn: done ? d(due) : "" });
  const followups = [
    fu("f1", "Confirm page limit for the records digitization response", "Email", -3, "JM", "k1", "o6"),
    fu("f2", "Walk through draft RFP comments before submitting", "Meeting", 0, "JM", "k2", "o2"),
    fu("f3", "Ask about the set-aside decision for the analytics upgrade", "Call", 1, "RL", "k3", "o3"),
    fu("f4", "Check timing of the clarification questions", "Call", -4, "TC", "k4", "o4"),
    fu("f5", "Confirm kickoff attendees and agenda", "Email", 3, "RL", "k5", "o11"),
    fu("f6", "Ask whether orals are scheduled", "Email", 10, "AP", "k6", "o10"),
    fu("f7", "Share example screens for the mobile inspection RFI", "Email", 0, "JM", "k7", "o17"),
    fu("f8", "Confirm learner counts for the curriculum proposal", "Call", -5, "AP", "k8", "o5"),
    fu("f9", "Check for updated RFI responses", "Task", 14, "RL", "k9", "o3"),
    fu("f10", "Talk through depot turnaround pain points", "Meeting", 2, "JM", "k10", "o7"),
    fu("f11", "Align on the staffing plan for the service desk bid", "Meeting", -1, "JM", "k11", "o1"),
    fu("f12", "Monthly mentor check-in", "Meeting", 4, "RL", "k12", ""),
    fu("f13", "Get teaming agreement comments back", "Email", 0, "RL", "k13", "o3"),
    fu("f14", "Confirm the white paper format with the consortium", "Email", 6, "RL", "k14", "o9"),
    fu("f15", "Final technical volume sign-off", "Meeting", 5, "AP", "k15", "o5"),
    fu("f16", "Intro call about their network operations bench", "Call", 3, "JM", "k16", ""),
    fu("f17", "Send NDA paperwork", "Task", 1, "TC", "k17", ""),
    fu("f18", "Decide whether renewing the agreement makes sense", "Task", 38, "JM", "k18", ""),
    fu("f19", "Prep agenda for the weekly pipeline review", "Task", 0, "JM", "", ""),
    fu("f20", "Collect two past performance write-ups", "Task", 4, "JM", "", "o2"),
    fu("f21", "Draft answers to expected clarification questions", "Task", 2, "TC", "", "o4"),
    fu("f22", "Hold the go / no-go meeting for the analytics upgrade", "Meeting", 1, "RL", "", "o3"),
    fu("f23", "File notes from vendor outreach day", "Task", -2, "JM", "", "", true),
    fu("f24", "Send capability statement outline", "Email", -9, "JM", "k1", "o6", true),
    fu("f25", "Book the site walk for the RF survey", "Call", -7, "TC", "k4", "o8", true),
    fu("f26", "Share the draft volume with Sample Learning Studio", "Email", -4, "AP", "k15", "o5", true),
    fu("f27", "Send RFI questions", "Email", -12, "RL", "k3", "o3", true),
    fu("f28", "Countersign the teaming agreement", "Task", -18, "JM", "k11", "o1", true),
    fu("f29", "Send monthly status report", "Email", -26, "TC", "k6", "", true)
  ];

  const contracts = [
    { id: "c1", title: "Satellite Terminal Field Support", number: "SAMPLE-TO-0101", vehicle: "Sample Communications BPA", agency: "Example Field Communications Office",
      role: "Sub", prime: "p1", start: d(-60), end: d(305), owner: "TC", recompete: "", notes: "Field support for fixed and mobile terminals." },
    { id: "c2", title: "Systems Engineering Support", number: "SAMPLE-TO-0102", vehicle: "Demo Engineering Services MAC", agency: "Bureau of Illustrative Affairs",
      role: "Sub", prime: "p2", start: d(-24), end: d(706), owner: "RL", recompete: "", notes: "" },
    { id: "c3", title: "Help Desk Surge Support", number: "SAMPLE-TO-0103", vehicle: "Example Enterprise IT IDIQ", agency: "Department of Sample Services",
      role: "Sub", prime: "p1", start: d(-130), end: d(105), owner: "AP", recompete: "", notes: "Customer has hinted at a follow-on." },
    { id: "c4", title: "Radio Network Sustainment", number: "SAMPLE-TO-0104", vehicle: "Sample Communications BPA", agency: "Example Field Communications Office",
      role: "Sub", prime: "p1", start: d(-400), end: d(190), owner: "JM", recompete: "o7", notes: "Recompete is being tracked as Radio Systems Sustainment." },
    { id: "c5", title: "Training Delivery Support", number: "SAMPLE-TO-0105", vehicle: "Placeholder Professional Services Schedule", agency: "Agency for Example Standards",
      role: "Sub", prime: "p2", start: d(-300), end: d(430), owner: "AP", recompete: "", notes: "" },
    { id: "c6", title: "Field Survey Pilot", number: "SAMPLE-PO-0106", vehicle: "", agency: "Placeholder Logistics Command",
      role: "Prime", prime: "", start: d(-200), end: d(-10), owner: "TC", recompete: "", notes: "Small open-market purchase order. Closed out." }
  ];

  // "Our profile" drives the sample match score. Editable from the Our profile dialog.
  const profile = {
    naics: ["541512", "541511", "541519", "541611", "541330"],
    setAsides: ["Small Business", "SDVOSB", "VOSB"],
    vehicles: ["Sample Agency Support BPA"]
  };

  // Respond-by queue. Due times are hours from now (h) or a day offset plus a local time.
  // An empty draft shows the placeholder template for its kind.
  const at = (days, time) => `${d(days)}T${time}`;
  const rb = (id, kind, title, org, pursuit, owner, due, status, sent) =>
    ({ id, kind, title, org, pursuit, owner, due, status, draft: "", sentBy: sent ? owner : "", sentOn: sent ? d(sent) : "" });
  const responses = [
    rb("r1", "RFI", "Mobile Field Inspection App: capability questions", "Department of Sample Services", "o17", "AP", h(5), "Drafting"),
    rb("r2", "Sources sought", "Records Digitization Services capability statement", "Department of Sample Services", "o6", "JM", h(-26), "Drafting"),
    rb("r3", "Partner request", "Staffing plan input for the service desk bid", "Example Prime Systems", "o1", "RL", h(2), "New"),
    rb("r4", "Solicitation", "Draft RFP comments: Program Management Support Services", "Federal Example Administration", "o2", "JM", at(2, "14:00"), "Ready for review"),
    rb("r5", "Sources sought", "RF Site Survey Support response", "Placeholder Logistics Command", "o8", "TC", at(4, "12:00"), "New"),
    rb("r6", "Solicitation", "Final questions on learner counts", "Bureau of Illustrative Affairs", "o5", "AP", h(-3), "New"),
    rb("r7", "RFI", "Grants Management System Support: market research questions", "Federal Example Administration", "o18", "RL", at(1, "10:00"), "Sent", -1),
    rb("r8", "Partner request", "Network operations staffing availability", "Placeholder Network Group", "", "JM", h(-50), "Skipped")
  ];

  return { version: 4, team, pursuits, partners, contacts, followups, contracts, profile, responses };
};

// Fictional solicitations for the "Import from SAM.gov (sample)" dialog. Nothing is fetched.
window.IQ_SAM_SAMPLE = function (d) {
  "use strict";
  return [
    { solicitation: "SAMPLE-0031", title: "Help Desk Knowledge Base Refresh", agency: "Department of Sample Services", type: "RFP", naics: "541512",
      setAside: "Small Business", role: "Prime", route: "Own bid", vehicle: "", due: d(24), notice: "example.gov/notices/SAMPLE-0031",
      summary: "Refresh self-service articles and agent scripts for a tiered help desk." },
    { solicitation: "SAMPLE-0032", title: "Field Network Survey Services", agency: "Placeholder Logistics Command", type: "Sources Sought", naics: "541330",
      setAside: "SDVOSB", role: "Prime", route: "Own bid", vehicle: "", due: d(5), notice: "example.gov/notices/SAMPLE-0032",
      summary: "Short capability statement for site surveys at three sample depots." },
    { solicitation: "SAMPLE-0033", title: "Learning Portal Content Updates", agency: "Bureau of Illustrative Affairs", type: "RFI", naics: "611710",
      setAside: "8(a)", role: "Prime", route: "Open market", vehicle: "", due: d(19), notice: "example.gov/notices/SAMPLE-0033",
      summary: "Update course modules and learner guides on an existing portal." },
    { solicitation: "SAMPLE-0034", title: "Records Scanning Pilot", agency: "Agency for Example Standards", type: "RFI", naics: "541611",
      setAside: "WOSB", role: "Prime", route: "Own bid", vehicle: "", due: d(12), notice: "example.gov/notices/SAMPLE-0034",
      summary: "Pilot to scan and index a small set of paper case files." },
    { solicitation: "SAMPLE-0035", title: "Data Platform Task Order", agency: "Office of Demo Programs", type: "Task order", naics: "541519",
      setAside: "Full and Open", role: "Sub", route: "Partner vehicle", vehicle: "Example Enterprise IT IDIQ", due: d(30), notice: "example.gov/notices/SAMPLE-0035",
      summary: "Task order for data pipeline support under an enterprise IT vehicle." },
    { solicitation: "SAMPLE-0006", title: "Records Digitization Services", agency: "Department of Sample Services", type: "Sources Sought", naics: "541611",
      setAside: "VOSB", role: "Prime", route: "Own bid", vehicle: "", due: d(14), notice: "example.gov/notices/SAMPLE-0006",
      summary: "Capability statement for digitizing archived records." }
  ];
};
