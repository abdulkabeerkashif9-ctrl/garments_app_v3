frappe.ui.form.on('Sales Order', {
	refresh(frm) {
		if (frm.doc.docstatus === 0) {
			frm.add_custom_button(__('Towel Costing Sheet'), function() {
				erpnext.utils.map_current_doc({
					method: "garments_app_v3.garments_app.doctype.towel_costing_sheet.towel_costing_sheet.make_sales_order",
					source_doctype: "Towel Costing Sheet",
					target: frm,
					setters: {},
					get_query_filters: {
						docstatus: ["!=", 2]
					}
				})
			}, __('Get Items From'))
		}

		if (frm.doc.docstatus === 1) {

			// 2026-09-15 (feature v3) - "In Sales Order, Create Weaving
			// Contract button is needed in Sales Order" (your words).
			// Opens a new, unsaved Weaving Contract prefilled with this
			// Sales Order - the user then uses Weaving Contract's own
			// existing "Get Items From > Sales Order" button to pull the
			// actual item/BOM rows, rather than duplicating that fetch
			// logic here.
			// all contracts under one "Create Contract" dropdown
			frm.add_custom_button(__("Weaving Contract"), () => create_weaving_contract(frm), __("Create Contract"));
			frm.add_custom_button(__("Fabric Dyeing Contract"), () => create_dyeing_contract(frm), __("Create Contract"));
			// Yarn Dyeing Contract: only when a TCS of this order has a Dyeing Type other than Solid
			frappe.call({
				method: "mjfsd_v3.loom_production.events.create_dyeing_contract.has_non_solid_dyeing",
				args: { sales_order: frm.doc.name },
				callback: (r) => {
					if (r.message) {
						frm.add_custom_button(
							__("Yarn Dyeing Contract"),
							() => create_yarn_dyeing_contract(frm),
							__("Create Contract")
						);
					}
				}
			});

			// 2026-09-26 - "Create Material Request" dropdown: Yarn (TCS Raw
			// Materials x Sales Order Qty) and Trims & Accessories (TCS
			// Trims Gross Qty x Total Ctn/Total Packs/A Qty, by Consumption
			// Unit - updated 2026-09-28, see create_material_request.py).
			// Opens an unsaved Material Request.
			frm.add_custom_button(
				__("Yarn"),
				() => create_material_request(frm, "Yarn"),
				__("Create Material Request")
			);
			frm.add_custom_button(
				__("Trims & Accessories"),
				() => create_material_request(frm, "Trims & Accessories"),
				__("Create Material Request")
			);
		}
	}
});

frappe.ui.form.on("Sales Order Item", {
	qty(frm, cdt, cdn) {
		recalc_row(frm, cdt, cdn);
	},
	custom_b_qty_percent(frm, cdt, cdn) {
		recalc_row(frm, cdt, cdn);
	},
	custom_pcs_per_pack(frm, cdt, cdn) {
		recalc_row(frm, cdt, cdn);
	},
	custom_pack_per_ctn(frm, cdt, cdn) {
		recalc_row(frm, cdt, cdn);
	},
	custom_set(frm) {
		recalc_total_sets(frm);
		recalc_packs(frm);
	},
	custom_assortment(frm) {
		recalc_packs(frm);
	},
	custom_color(frm) {
		recalc_packs(frm);
	},
	item_code(frm, cdt, cdn) {
		recalc_packs(frm);
		sync_towel_costing_sheet(frm, cdt, cdn);
		fetch_gsm(frm, cdt, cdn);
	},
	custom_towel_costing_sheet(frm, cdt, cdn) {
		fetch_gsm(frm, cdt, cdn);
	},
	items_remove(frm) {
		recalc_total_sets(frm);
		recalc_packs(frm);
	}
});

// Live preview only - the server's validate() recalculates these fresh on
// every save regardless of what the client sent, so this can't drift the
// document, it just avoids the user waiting for a save to see the number.
function recalc_row(frm, cdt, cdn) {
	let row = locals[cdt][cdn];
	let ab_qty = flt(row.qty) * (1 + flt(row.custom_b_qty_percent) / 100);
	frappe.model.set_value(cdt, cdn, "custom_ab_qty", ab_qty);

	recalc_packs(frm);
}

// Total Packs / Total Ctn with Assortment: a group = sum of A Qty / sum of Pcs per Pack (packs) and packs / Pack Per Ctn
// of the first row (cartons), saved on the first row of the group, 0 on the others. Other rows: per row as always.
//   Color Assorted - same Item + Set #  |  Size Assorted - same Color + Set #  |  Size + Color Assorted - same Set #
// Live preview only - sales_order_dyeing_calc.py recalculates the same on save.
function assortment_key(row) {
	const kind = (row.custom_assortment || "Solid").trim();
	const set_no = (row.custom_set || "").trim();
	if (kind === "Solid" || !set_no) {
		return null;
	}
	if (kind === "Color Assorted") {
		return [kind, set_no, row.item_code || ""].join("|");
	}
	if (kind === "Size Assorted") {
		return [kind, set_no, row.custom_color || ""].join("|");
	}
	if (kind === "Size + Color Assorted") {
		return [kind, set_no].join("|");
	}
	return null;
}

function recalc_packs(frm) {
	const rows = frm.doc.items || [];
	const result = new Map();
	const groups = {};
	rows.forEach((row) => {
		const key = assortment_key(row);
		if (key !== null) {
			(groups[key] = groups[key] || []).push(row);
		}
	});
	Object.values(groups).forEach((members) => {
		const pcs = members.reduce((t, m) => t + flt(m.custom_pcs_per_pack), 0);
		const packs = pcs ? members.reduce((t, m) => t + flt(m.qty), 0) / pcs : 0;
		const per_ctn = flt(members[0].custom_pack_per_ctn);
		result.set(members[0], [packs, per_ctn ? packs / per_ctn : 0]);
		members.slice(1).forEach((m) => result.set(m, [0, 0]));
	});
	rows.forEach((row) => {
		if (!result.has(row)) {
			const per_pack = flt(row.custom_pcs_per_pack);
			const per_ctn = per_pack * flt(row.custom_pack_per_ctn);
			result.set(row, [per_pack ? flt(row.qty) / per_pack : 0, per_ctn ? flt(row.qty) / per_ctn : 0]);
		}
	});
	result.forEach(([packs, ctn], row) => {
		if (flt(row.custom_total_packs) !== packs) {
			frappe.model.set_value(row.doctype, row.name, "custom_total_packs", packs);
		}
		if (flt(row.custom_total_ctn) !== ctn) {
			frappe.model.set_value(row.doctype, row.name, "custom_total_ctn", ctn);
		}
	});
}

// Live preview only - same reasoning as recalc_row above. "when I create
// more rows of same finish item because it has different colors, it
// should automatically puts the same Towel Costing Sheet reference if
// item code is same" (your words). Copies from any sibling row on this
// Sales Order with the same Item Code that already has one set.
function sync_towel_costing_sheet(frm, cdt, cdn) {
	let row = locals[cdt][cdn];
	if (!row.item_code || row.custom_towel_costing_sheet) {
		return;
	}
	let match = (frm.doc.items || []).find(
		(r) => r.item_code === row.item_code && r.custom_towel_costing_sheet && r.name !== row.name
	);
	if (match) {
		frappe.model.set_value(cdt, cdn, "custom_towel_costing_sheet", match.custom_towel_costing_sheet);
	}
}

// Live preview only, same reasoning as recalc_row above - GSM is fetched
// from the Towel Costing Sheet's Finish Item table (row whose Article
// matches this row's Item), which isn't loaded on the Sales Order form,
// so this needs a server round trip instead of a local calc.
function fetch_gsm(frm, cdt, cdn) {
	let row = locals[cdt][cdn];
	if (!row.custom_towel_costing_sheet || !row.item_code) {
		return;
	}
	frappe.call({
		method: "garments_app_v3.events.sales_order_dyeing_calc.get_gsm_from_tcs_api",
		args: { towel_costing_sheet: row.custom_towel_costing_sheet, item_code: row.item_code },
		callback: (r) => {
			frappe.model.set_value(cdt, cdn, "custom_gsm", r.message || 0);
		}
	});
}

function recalc_total_sets(frm) {
	let highest = 0;
	(frm.doc.items || []).forEach((row) => {
		let match = /^Set (\d+)$/.exec((row.custom_set || "").trim());
		if (match) {
			highest = Math.max(highest, parseInt(match[1], 10));
		}
	});
	frm.set_value("custom_total_sets", highest ? `Set ${highest}` : "");
}

function create_material_request(frm, request_for) {
	frappe.call({
		method: "garments_app_v3.events.create_material_request.make_material_request",
		args: { sales_order: frm.doc.name, request_for: request_for },
		freeze: true,
		callback: (r) => {
			if (!r.message) return;
			frappe.model.sync(r.message);
			frappe.set_route("Form", r.message.doctype, r.message.name);
		}
	});
}

function create_dyeing_contract(frm) {
	frappe.call({
		method: "mjfsd_v3.loom_production.events.create_dyeing_contract.create_dyeing_contract_from_sales_order",
		args: { sales_order: frm.doc.name },
		freeze: true,
		callback: (r) => {
			if (!r.message) {
				return;
			}
			let doc = r.message;
			frappe.model.sync(doc);
			frappe.set_route("Form", doc.doctype, doc.name);
		}
	});
}

function create_yarn_dyeing_contract(frm) {
	frappe.call({
		method: "mjfsd_v3.loom_production.events.create_dyeing_contract.create_yarn_dyeing_contract_from_sales_order",
		args: { sales_order: frm.doc.name },
		freeze: true,
		callback: (r) => {
			if (!r.message) {
				return;
			}
			frappe.model.sync(r.message);
			frappe.set_route("Form", r.message.doctype, r.message.name);
		}
	});
}

function create_weaving_contract(frm) {
	// 2026-09-16 fix - used to be a bare `frappe.new_doc("Weaving Contract",
	// {sales_order: ...})`, which only prefilled the Sales Order link and
	// left every other field blank, forcing the user to then run Weaving
	// Contract's own "Get Items From > Sales Order" picker themselves
	// ("doesn't fetch any data ... it should ask for finish item first and
	// then take the user to weaving contract form and all the data that is
	// fetched" - your words). Now asks for Finish Item right here (same
	// weaving-balance list Weaving Contract's own picker shows), then
	// builds the draft server-side reusing that exact same fetch logic, so
	// both paths always agree.
	frappe.call({
		method: "emadi_v3.emadi.events.get_items_from_sales_order.get_sales_order_items",
		args: { sales_order: frm.doc.name },
		callback: (r) => {
			let items = r.message || [];
			if (!items.length) {
				frappe.msgprint(__("No items with a pending weaving balance were found on this Sales Order."));
				return;
			}
			if (items.length > 1) {
				// several unique items: build one Commercial Multi Item contract with all of them
				frappe.call({
					method: "emadi_v3.emadi.events.get_items_from_sales_order.create_weaving_contract_from_sales_order",
					args: { sales_order: frm.doc.name },
					freeze: true,
					callback: (res) => {
						if (!res.message) return;
						frappe.model.sync(res.message);
						frappe.set_route("Form", res.message.doctype, res.message.name);
					}
				});
				return;
			}
			pick_finish_item(frm, items);
		}
	});
}

function pick_finish_item(frm, items) {
	let by_label = {};
	let options = items.map((d) => {
		let label = flt(d.yarn_balance_lbs)
			? `${d.item_code} (Yarn balance: ${format_number(d.yarn_balance_lbs)} lbs)`
			: `${d.item_code} (Balance: ${d.balance_qty})`;
		by_label[label] = d;
		return label;
	});

	frappe.prompt(
		[{
			fieldname: "item",
			label: __("Finish Item"),
			fieldtype: "Select",
			options: options,
			reqd: 1
		}],
		(values) => {
			let selected = by_label[values.item];
			frappe.call({
				method: "emadi_v3.emadi.events.get_items_from_sales_order.create_weaving_contract_from_sales_order",
				args: {
					sales_order: frm.doc.name,
					item_code: selected.item_code
				},
				freeze: true,
				callback: (r) => {
					if (!r.message) return;
					frappe.model.sync(r.message);
					frappe.set_route("Form", r.message.doctype, r.message.name);
				}
			});
		},
		__("Select Finish Item"),
		__("Create")
	);
}