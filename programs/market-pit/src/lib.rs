use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;

declare_id!("9Vdmi2AdgdozzpB8PCVdktLMjvTmGHPdGBt9ogAxRnuV");

pub const ROUND_SEED: &[u8] = b"round";
pub const START_PRICE: i64 = 10_000; // synthetic price in cents ($100.00)
pub const ROUND_TICKS: u64 = 60;

#[ephemeral]
#[program]
pub mod market_pit {
    use super::*;

    /// Create/reset the caller's round PDA on the base layer.
    pub fn initialize(ctx: Context<Initialize>, seed: u64) -> Result<()> {
        let round = &mut ctx.accounts.round;
        round.authority = ctx.accounts.user.key();
        round.price = START_PRICE;
        round.tick = 0;
        round.player_score = 0;
        round.bot_score = 0;
        round.seed = seed;
        round.player_pos = 0;
        round.bot_pos = 0;
        round.state = 0; // 0 = lobby, 1 = live in ER, 2 = settled
        round.bump = ctx.bumps.round;
        msg!("Round {} initialized seed {}", round.key(), seed);
        Ok(())
    }

    /// Delegate the round PDA to an Ephemeral Rollup validator.
    pub fn delegate(ctx: Context<DelegateInput>) -> Result<()> {
        let payer_key = ctx.accounts.payer.key();
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[ROUND_SEED, payer_key.as_ref()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Player flips LONG (+1), SHORT (-1) or FLAT (0). Runs in the ER.
    pub fn flip(ctx: Context<Play>, pos: i8) -> Result<()> {
        require!(pos >= -1 && pos <= 1, PitError::BadPosition);
        let round = &mut ctx.accounts.round;
        round.player_pos = pos;
        round.state = 1;
        Ok(())
    }

    /// One synthetic price tick. The client crank sends the price delta
    /// (cents) and the bot's current position; scores settle per tick:
    /// score += pos * delta. Runs in the ER, ~1 tx/second for 60s.
    pub fn tick(ctx: Context<Play>, delta: i64, bot_pos: i8) -> Result<()> {
        require!(bot_pos >= -1 && bot_pos <= 1, PitError::BadPosition);
        require!(delta.abs() <= 500, PitError::BadDelta);
        let round = &mut ctx.accounts.round;
        require!(round.tick < ROUND_TICKS, PitError::RoundOver);
        round.bot_pos = bot_pos;
        round.price += delta;
        round.player_score += round.player_pos as i64 * delta;
        round.bot_score += bot_pos as i64 * delta;
        round.tick += 1;
        round.state = 1;
        msg!(
            "tick {} price {} player {} bot {}",
            round.tick,
            round.price,
            round.player_score,
            round.bot_score
        );
        Ok(())
    }

    /// Commit ER state back to Solana, keep delegation.
    pub fn commit(ctx: Context<Settle>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit(&[ctx.accounts.round.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Final settle: mark settled, commit + undelegate to base layer.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let round = &mut ctx.accounts.round;
        round.state = 2;
        round.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.round.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + 96,
        seeds = [ROUND_SEED, user.key().as_ref()],
        bump
    )]
    pub round: Account<'info, Round>,
    #[account(mut)]
    pub user: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateInput<'info> {
    pub payer: Signer<'info>,
    /// CHECK The round PDA to delegate
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Play<'info> {
    #[account(mut, seeds = [ROUND_SEED, authority.key().as_ref()], bump = round.bump, has_one = authority)]
    pub round: Account<'info, Round>,
    pub authority: Signer<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [ROUND_SEED, payer.key().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
}

#[account]
pub struct Round {
    pub authority: Pubkey,
    pub price: i64,
    pub tick: u64,
    pub player_score: i64,
    pub bot_score: i64,
    pub seed: u64,
    pub player_pos: i8,
    pub bot_pos: i8,
    pub state: u8,
    pub bump: u8,
}

#[error_code]
pub enum PitError {
    #[msg("position must be -1, 0 or 1")]
    BadPosition,
    #[msg("delta too large")]
    BadDelta,
    #[msg("round already finished")]
    RoundOver,
}
