import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { env } from '../config/env.js';

/** What goes to the model: a fixed system prompt and one user message with the group's data. */
export interface AiPrompt {
  system: string;
  user: string;
}

export interface AiCompletion {
  /** Structured output as the model returned it; validated by the caller (never trusted as is). */
  output: unknown;
  /** Model that actually answered. */
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** The provider is down, declined the request, or returned nothing usable. Costs the user nothing. */
export class AiCallError extends Error {
  constructor(
    message: string,
    readonly usage: { model: string | null; inputTokens: number; outputTokens: number } = { model: null, inputTokens: 0, outputTokens: 0 },
  ) {
    super(message);
  }
}

/**
 * LLM access for "Pitanja o vašoj ekipi" (PLAN §3.15). Injectable so e2e tests swap it for a fake —
 * tests never call the real API.
 */
export abstract class AiClient {
  /** false = no API key → the feature is off everywhere (`features.aiQuestions = false`). */
  abstract get available(): boolean;
  /** Throws AiCallError on any provider failure or refusal. */
  abstract generateQuestions(prompt: AiPrompt): Promise<AiCompletion>;
}

/**
 * Shape the model is asked for (structured output). Deliberately loose — length, type rules, banned words and
 * duplicates are checked afterwards in ai-questions.validate.ts.
 */
export const AiQuestionsOutput = z.object({
  questions: z.array(
    z.object({
      type: z.enum(['PICK_ONE', 'YES_NO', 'OPTIONS', 'WOULD_YOU_RATHER', 'WRITE']),
      text: z.string(),
      options: z.array(z.string()),
    }),
  ),
});

const REQUEST_TIMEOUT_MS = 90_000;

@Injectable()
export class AnthropicAiClient extends AiClient {
  private readonly logger = new Logger(AnthropicAiClient.name);
  private client: Anthropic | undefined;

  get available(): boolean {
    return !!env().ANTHROPIC_API_KEY;
  }

  async generateQuestions(prompt: AiPrompt): Promise<AiCompletion> {
    const apiKey = env().ANTHROPIC_API_KEY;
    if (!apiKey) throw new AiCallError('ANTHROPIC_API_KEY is not set');
    this.client ??= new Anthropic({ apiKey, maxRetries: 1, timeout: REQUEST_TIMEOUT_MS });

    let message;
    try {
      message = await this.client.beta.messages.parse({
        model: env().AI_MODEL,
        max_tokens: 16000,
        // Thinking stays adaptive (the default); a short creative batch does not need more than medium effort.
        output_config: { effort: 'medium', format: betaZodOutputFormat(AiQuestionsOutput) },
        // A policy decline on the requested model is retried server-side on its default fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        this.logger.error(`Anthropic credentials rejected (${err.status})`);
      } else if (err instanceof Anthropic.RateLimitError) {
        this.logger.warn('Anthropic rate limit hit');
      } else if (err instanceof Anthropic.APIConnectionError) {
        this.logger.warn(`Anthropic unreachable: ${err.message}`);
      } else if (err instanceof Anthropic.APIError) {
        this.logger.warn(`Anthropic API error ${err.status}: ${err.message}`);
      } else {
        // e.g. the structured output did not parse
        this.logger.warn(`AI generation failed: ${(err as Error).message}`);
      }
      throw new AiCallError('AI provider call failed');
    }

    const usage = {
      model: message.model,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    };
    if (message.stop_reason === 'refusal') {
      this.logger.warn(`AI generation declined (${message.stop_details?.category ?? 'no category'})`);
      throw new AiCallError('The model declined the request', usage);
    }
    if (message.stop_reason === 'max_tokens' || message.parsed_output == null) {
      throw new AiCallError(`No usable output (stop_reason ${message.stop_reason})`, usage);
    }
    return { output: message.parsed_output, ...usage };
  }
}
