import { MarkdownPostProcessorContext, MarkdownRenderer, MarkdownRenderChild, App, TFile } from "obsidian";
import { LinearService, IssueOptions } from "../services/LinearService";
import type { Issue, WorkflowState } from "@linear/sdk";
import { LinearPluginSettings } from '../settings';
import { parseYaml } from 'obsidian';

export class LinearProcessor extends MarkdownRenderChild {
    private linearService: LinearService;
    private readonly RECENT_DAYS = 3;
    private readonly RECENT_MS = 3 * 24 * 60 * 60 * 1000;

    constructor(private settings: LinearPluginSettings, containerEl: HTMLElement, private app: App) {
        super(containerEl);
        this.linearService = new LinearService(settings);
    }

    private log(message: string, data?: any, isError: boolean = false) {
        if (!this.settings.debugMode) return;
        
        const prefix = '🔄 Linear Plugin: ';
        if (isError) {
            console.error(prefix + message, data);
        } else {
            console.log(prefix + message, data || '');
        }
    }

    private parseOptions(source: string): IssueOptions {
        const options: IssueOptions = {};
        
        try {
            // Use parseYaml to parse the source
            const parsed = parseYaml(source.trim());
            this.log('Parsing options from YAML:', parsed);
            
            if (parsed && typeof parsed === 'object') {
                if (parsed.limit && typeof parsed.limit === 'number' && parsed.limit > 0) {
                    options.limit = parsed.limit;
                }
                
                if (parsed.team && typeof parsed.team === 'string') {
                    options.teamName = parsed.team;
                }
                
                if (parsed.status && typeof parsed.status === 'string') {
                    options.status = parsed.status;
                }
                
                if (parsed.assignee && typeof parsed.assignee === 'string') {
                    options.assigneeEmail = parsed.assignee;
                }
                
                if (parsed.sorting && typeof parsed.sorting === 'string') {
                    const sortValue = parsed.sorting.toLowerCase();
                    if (sortValue === 'date' || sortValue === 'datedescending') {
                        options.sorting = {
                            field: 'date',
                            direction: 'desc'
                        };
                    } else if (sortValue === 'dateascending') {
                        options.sorting = {
                            field: 'date',
                            direction: 'asc'
                        };
                    }
                }
                
                if (parsed.hideDescription && parsed.hideDescription === true) {
                    options.hideDescription = true;
                }
                
                if (parsed.static && parsed.static === true) {
                    options.static = true;
                }
                
                if ((parsed.comments && parsed.comments === true) || (parsed.includeComments && parsed.includeComments === true)) {
                    options.includeComments = true;
                }
            }
            
            this.log('Final parsed options:', options);
        } catch (error) {
            // This is an actual error in parsing, so we'll log it as an error
            this.log("Failed to parse Linear block options", error, true);
        }

        return options;
    }

    private async issueToMarkdown(issue: Issue, options: IssueOptions): Promise<string> {
        let markdown = '';
        
        // Title with link
        markdown += `### [${issue.identifier}: ${issue.title}](${issue.url})\n\n`;
        
        // Metadata
        const metadata: string[] = [];
        
        // Status
        if (issue.state) {
            const state = await issue.state;
            metadata.push(`**Estado:** ${state.name}`);
        }
        
        // Due date
        if (issue.dueDate) {
            const dueDate = new Date(issue.dueDate);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);
            
            let dueDateText = '';
            if (dueDate.toDateString() === today.toDateString()) {
                dueDateText = `📅 **Vence Hoy:** ${dueDate.toLocaleDateString()}`;
            } else if (dueDate.toDateString() === tomorrow.toDateString()) {
                dueDateText = `📅 **Vence Mañana:** ${dueDate.toLocaleDateString()}`;
            } else if (dueDate < today) {
                dueDateText = `⚠️ **Atrasado:** ${dueDate.toLocaleDateString()}`;
            } else {
                dueDateText = `📅 **Vence:** ${dueDate.toLocaleDateString()}`;
            }
            metadata.push(dueDateText);
        } else {
            metadata.push('📅 **Sin fecha de vencimiento**');
        }
        
        if (metadata.length > 0) {
            markdown += metadata.join(' | ') + '\n\n';
        }
        
        // Description
        if (!options.hideDescription && issue.description) {
            markdown += issue.description + '\n\n';
        }
        
        // Comments
        if (options.includeComments) {
            try {
                const comments = await this.linearService.getCommentsForIssue(issue.id);
                if (comments && comments.length > 0) {
                    markdown += '**Comentarios:**\n\n';
                    for (const c of comments) {
                        const createdAt = c.createdAt ? new Date(c.createdAt) : null;
                        const isRecent = createdAt ? (Date.now() - createdAt.getTime()) <= this.RECENT_MS : false;
                        const author = c.authorName || 'Sin autor';
                        const date = createdAt ? createdAt.toLocaleString() : '';
                        // Mark recent comments in the static output for visibility
                        const recentMarker = isRecent ? ' 🔔 **(Reciente)**' : '';
                        // Indent comment body for readability
                        markdown += `- **${author}** (${date})${recentMarker}:\n\n`;
                        // Preserve comment body as-is (it may already be markdown)
                        markdown += c.body + '\n\n';
                    }
                    markdown += '---\n\n';
                }
            } catch (e) {
                this.log('Failed to fetch comments for markdown output', e, true);
            }
        }

        markdown += '---\n\n';

        return markdown;
    }

    private async replaceBlockWithStatic(ctx: MarkdownPostProcessorContext, staticContent: string) {
        const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
        if (!(file instanceof TFile)) {
            this.log('Could not find file for static replacement', ctx.sourcePath, true);
            return;
        }

        const content = await this.app.vault.read(file);
        const lines = content.split('\n');
        
        // Find the code block boundaries
        const sectionInfo = ctx.getSectionInfo(this.containerEl);
        if (!sectionInfo) {
            this.log('Could not get section info for static replacement', null, true);
            return;
        }

        const startLine = sectionInfo.lineStart;
        const endLine = sectionInfo.lineEnd;
        
        // Replace the code block with static content
        const before = lines.slice(0, startLine).join('\n');
        const after = lines.slice(endLine + 1).join('\n');
        
        const newContent = before + '\n' + staticContent.trim() + '\n' + after;
        
        await this.app.vault.modify(file, newContent);
        this.log('Replaced code block with static content');
    }

    private async renderIssue(container: HTMLDivElement, issue: Issue, options: IssueOptions, ctx: MarkdownPostProcessorContext) {
        this.log('Rendering issue:', {
            id: issue.id,
            identifier: issue.identifier,
            title: issue.title,
            dueDate: issue.dueDate,
            formattedDueDate: issue.dueDate ? new Date(issue.dueDate).toLocaleDateString() : 'No due date'
        });

        try {
            const issueEl = container.createDiv({ cls: "linear-issue" });

            // Create issue header with number and title
            const headerEl = issueEl.createDiv({ cls: "linear-issue-header" });
            const link = headerEl.createEl("a", {
                cls: "linear-issue-title",
                href: issue.url,
                text: `${issue.identifier}: ${issue.title}`
            });
            link.setAttribute("target", "_blank");

            // Add metadata section for due date and other info
            const metadataEl = issueEl.createDiv({ cls: "linear-issue-metadata" });

            // Add due date if available
            if (issue.dueDate) {
                this.log('Processing due date:', issue.dueDate);
                const dueDate = new Date(issue.dueDate);
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const tomorrow = new Date(today);
                tomorrow.setDate(tomorrow.getDate() + 1);
                
                let dueDateText = '';
                let dueDateClass = '';
                
                if (dueDate.toDateString() === today.toDateString()) {
                    dueDateText = '📅 Due Today';
                    dueDateClass = 'due-today';
                } else if (dueDate.toDateString() === tomorrow.toDateString()) {
                    dueDateText = '📅 Due Tomorrow';
                    dueDateClass = 'due-tomorrow';
                } else if (dueDate < today) {
                    dueDateText = `⚠️ Overdue: ${dueDate.toLocaleDateString()}`;
                    dueDateClass = 'overdue';
                } else {
                    dueDateText = `📅 Due: ${dueDate.toLocaleDateString()}`;
                    dueDateClass = 'upcoming';
                }

                this.log('Creating due date element:', {
                    text: dueDateText,
                    class: dueDateClass,
                    originalDate: issue.dueDate,
                    parsedDate: dueDate
                });

                metadataEl.createSpan({
                    cls: `linear-issue-due-date ${dueDateClass}`,
                    text: dueDateText
                });
            } else {
                this.log('No due date for issue');
                metadataEl.createSpan({
                    cls: 'linear-issue-due-date no-date',
                    text: '📅 No due date'
                });
            }

            // Add status if available
            if (issue.state) {
                const state = await issue.state;
                headerEl.createSpan({
                    cls: `linear-issue-status linear-status-${state.name.toLowerCase()}`,
                    text: state.name
                });
            }

            // Add description if available and not hidden
            if (!options.hideDescription && issue.description) {
                this.log('Rendering description', { 
                    hideDescription: options.hideDescription,
                    hasDescription: !!issue.description,
                    descriptionLength: issue.description?.length
                });
                const descriptionEl = issueEl.createDiv({ cls: "linear-issue-description" });
                await MarkdownRenderer.render(
                    this.app,
                    issue.description,
                    descriptionEl,
                    ctx.sourcePath,
                    this
                );
            } else {
                this.log('Skipping description', {
                    hideDescription: options.hideDescription,
                    hasDescription: !!issue.description,
                    reason: !issue.description ? 'no description' : 'hideDescription is true'
                });
            }

            // Add comments if requested
            if (options.includeComments) {
                try {
                    const comments = await this.linearService.getCommentsForIssue(issue.id);
                    if (comments && comments.length > 0) {
                        const commentsEl = issueEl.createDiv({ cls: 'linear-issue-comments' });
                        commentsEl.createDiv({ cls: 'linear-issue-comments-title', text: 'Comentarios' });
                        for (const c of comments) {
                            const createdAt = c.createdAt ? new Date(c.createdAt) : null;
                            const isRecent = createdAt ? (Date.now() - createdAt.getTime()) <= this.RECENT_MS : false;
                            const cls = isRecent ? 'linear-issue-comment recent' : 'linear-issue-comment';
                            const commentEl = commentsEl.createDiv({ cls });
                            const author = c.authorName || 'Sin autor';
                            const dateText = createdAt ? createdAt.toLocaleString() : '';
                            commentEl.createDiv({ cls: 'linear-issue-comment-meta', text: `${author} • ${dateText}` });
                            const bodyEl = commentEl.createDiv({ cls: 'linear-issue-comment-body' });
                            await MarkdownRenderer.render(this.app, c.body || '', bodyEl, ctx.sourcePath, this);
                        }
                    }
                } catch (e) {
                    this.log('Failed to render comments', e, true);
                }
            }
        } catch (error) {
            this.log('Failed to render issue', error, true);
            container.createDiv({
                cls: 'linear-error',
                text: `Failed to render issue ${issue.identifier}`
            });
        }
    }

    async process(source: string, el: HTMLDivElement, ctx: MarkdownPostProcessorContext) {
        this.log('Processing Linear block with source:', source);
        el.empty();
        el.createEl("p", { text: "Loading Linear issues..." });

        try {
            const options = this.parseOptions(source);
            this.log('Parsed options:', options);

            // Parse YAML once for all ID-related checks
            let parsed: any = {};
            try {
                parsed = parseYaml(source.trim());
            } catch {}

            // Support fetching multiple issues by IDs
            const issueIds = parsed.ids && Array.isArray(parsed.ids) ? parsed.ids : null;
            if (issueIds && issueIds.length > 0) {
                this.log('Fetching multiple issues by IDs:', issueIds);
                el.empty();
                
                // Handle static mode
                if (options.static) {
                    let staticContent = '';
                    for (const id of issueIds) {
                        if (typeof id !== 'string') continue;
                        const issue = await this.linearService.getIssueById(id);
                        if (issue) {
                            staticContent += await this.issueToMarkdown(issue, options);
                        } else {
                            staticContent += `> ⚠️ No Linear issue found for ID: ${id}\n\n`;
                        }
                    }
                    await this.replaceBlockWithStatic(ctx, staticContent);
                    el.createEl("p", { text: "✓ Content replaced with static markdown" });
                    return;
                }
                
                const container = el.createDiv({ cls: "linear-issues-container" });
                let found = false;
                for (const id of issueIds) {
                    if (typeof id !== 'string') continue;
                    const issue = await this.linearService.getIssueById(id);
                    if (issue) {
                        found = true;
                        await this.renderIssue(container, issue, options, ctx);
                    } else {
                        container.createDiv({
                            cls: 'linear-error',
                            text: `No Linear issue found for ID: ${id}`
                        });
                    }
                }
                if (!found) {
                    el.createEl("p", { text: `No Linear issues found for the provided IDs.` });
                }
                return;
            }

            // Support fetching a single issue by ID
            // Allow both 'id' and 'issueId' as keys for flexibility
            const issueId = parsed.id || parsed.issueId;
            if (issueId && typeof issueId === 'string') {
                this.log('Fetching single issue by ID:', issueId);
                const issue = await this.linearService.getIssueById(issueId);
                el.empty();
                if (issue) {
                    // Handle static mode
                    if (options.static) {
                        const staticContent = await this.issueToMarkdown(issue, options);
                        await this.replaceBlockWithStatic(ctx, staticContent);
                        el.createEl("p", { text: "✓ Content replaced with static markdown" });
                        return;
                    }
                    
                    const container = el.createDiv({ cls: "linear-issues-container" });
                    await this.renderIssue(container, issue, options, ctx);
                } else {
                    el.createEl("p", { text: `No Linear issue found for ID: ${issueId}` });
                }
                return;
            }

            // Fallback: fetch list of issues as before
            const issues = await this.linearService.getIssues(options);
            this.log('Fetched issues:', issues);

            el.empty();
            if (!issues.length) {
                const messages: string[] = [];
                if (options.teamName) messages.push(`team \"${options.teamName}\"`);
                if (options.status) messages.push(`status \"${options.status}\"`);
                if (options.assigneeEmail) messages.push(`assignee \"${options.assigneeEmail}\"`);
                if (options.sorting) messages.push(`sorted by ${options.sorting.field} ${options.sorting.direction}`);

                const message = messages.length 
                    ? `No issues found for ${messages.join(" and ")}` 
                    : "No issues found";
                this.log('No matching issues:', message);
                el.createEl("p", { text: message });
                return;
            }

            // Handle static mode for filtered issues
            if (options.static) {
                let staticContent = '';
                for (const issue of issues) {
                    staticContent += await this.issueToMarkdown(issue, options);
                }
                await this.replaceBlockWithStatic(ctx, staticContent);
                el.createEl("p", { text: "✓ Content replaced with static markdown" });
                return;
            }

            const container = el.createDiv({ cls: "linear-issues-container" });
            for (const issue of issues) {
                await this.renderIssue(container, issue, options, ctx);
            }
        } catch (error) {
            this.log('Failed to process Linear block', error, true);
            el.empty();
            el.createDiv({
                cls: 'linear-error',
                text: 'Error loading Linear issues. Please check the console for details.'
            });
        }
    }
} 