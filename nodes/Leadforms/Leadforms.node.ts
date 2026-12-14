import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { getQuizzes, leadformsRequest, normalizeLead } from '../GenericFunctions';

/**
 * Заявки LeadForms по запросу: лента после номера заявки (GET /v1/leads?since_id=) и пример заявки.
 * Для опроса по расписанию: храните номер последней полученной заявки и передавайте его в «After Lead ID».
 */
export class Leadforms implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'LeadForms',
		name: 'leadforms',
		icon: { light: 'file:../../icons/leadforms.svg', dark: 'file:../../icons/leadforms.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Get leads from LeadForms quizzes, pages and widgets',
		defaults: { name: 'LeadForms' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'leadformsApi', required: true }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Get Many', value: 'getMany', action: 'Get leads after a lead ID', description: 'Leads in order of arrival after the given lead' },
					{ name: 'Get Latest', value: 'getLatest', action: 'Get the latest leads', description: 'Newest leads first' },
					{ name: 'Get Sample', value: 'getSample', action: 'Get a sample lead', description: 'The latest lead, or a sample of the same shape if there are none' },
				],
				default: 'getMany',
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				displayOptions: { show: { operation: ['getMany', 'getLatest'] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { operation: ['getLatest'], returnAll: [false] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { operation: ['getMany'], returnAll: [false] } },
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				options: [
					{
						displayName: 'Quiz, Page or Widget Names or IDs',
						name: 'quizIds',
						type: 'multiOptions',
						typeOptions: { loadOptionsMethod: 'getQuizzes' },
						default: [],
						description:
							'Only these quizzes, pages or widgets. Leave empty for all. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['getMany'] } },
				options: [
					{
						displayName: 'After Lead ID',
						name: 'sinceId',
						type: 'number',
						default: 0,
						description: 'Return leads that arrived after this lead. 0 means from the very first lead.',
					},
				],
			},
		],
	};

	methods = { loadOptions: { getQuizzes } };

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
				const quizIds = (filters.quizIds ?? this.getNodeParameter('quizIds', i, [])) as number[];
				const qs: IDataObject = {};
				if (quizIds.length) qs.quiz_ids = quizIds.join(',');
				let leads: IDataObject[];
				if (operation === 'getSample') {
					const r = await leadformsRequest.call(this, 'GET', '/v1/leads/sample', undefined, qs);
					leads = (r.data as IDataObject[]) || [];
				} else {
					const all = this.getNodeParameter('returnAll', i, false) as boolean;
					const limit = all ? Infinity : Number(this.getNodeParameter('limit', i, 50));
					const latest = operation === 'getLatest';
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					let cursor = latest ? 0 : Number(options.sinceId ?? this.getNodeParameter('sinceId', i, 0));
					leads = [];
					// The API cursor moves forward only. Reverse a complete feed for newest first.
					if (latest && !all) qs.order = 'desc';
					const seen = new Set<number>();
					while (leads.length < limit) {
						seen.add(cursor);
						const size = Math.min(100, limit - leads.length);
						const response = await leadformsRequest.call(this, 'GET', '/v1/leads', undefined, {
							...qs, since_id: cursor, limit: size,
						});
						const page = response.data as IDataObject[];
						leads.push(...page.slice(0, size));
						const meta = response.meta as IDataObject | undefined;
						if ((latest && !all) || leads.length >= limit || !page.length ||
							!(meta?.has_more ?? (page.length === size))) break;
						cursor = Number(meta?.next_since_id ?? page[page.length - 1].id);
						if (!Number.isSafeInteger(cursor) || cursor <= 0 || seen.has(cursor)) {
							throw new NodeOperationError(this.getNode(), 'LeadForms returned an invalid or repeated cursor', { itemIndex: i });
						}
					}
					if (latest && all) leads.reverse();
				}
				for (const lead of leads) out.push({ json: normalizeLead(lead), pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
