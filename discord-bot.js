// Discord Bot for Manual Verification System
// This bot handles button interactions for verification requests

const { Client, GatewayIntentBits, InteractionType } = require('discord.js');
const express = require('express');

// Configuration
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const PORT = process.env.PORT || 3000;

// Store pending verifications (shared with API)
const pendingVerifications = new Map();
const verifiedUsers = new Map(); // Maps Discord ID to verified Roblox account info

// Create Discord client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent
    ]
});

// Create Express app for API endpoints
const app = express();
app.use(express.json());

// CORS headers
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    res.header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

// Health check
app.get('/', (req, res) => {
    res.json({ 
        status: 'ok',
        bot: client.user ? client.user.tag : 'Not connected',
        message: 'Discord Manual Verification Bot is running' 
    });
});

// Request verification endpoint
app.post('/request-verification', async (req, res) => {
    try {
        const { playerName, userId, displayName, accountAge, discordId, robloxUserId } = req.body;
        
        console.log(`Verification request from: ${playerName} (Discord Username: ${discordId})`);
        
        // Get verification channel ID from environment
        const channelId = process.env.DISCORD_VERIFICATION_CHANNEL_ID;
        const guildId = process.env.DISCORD_GUILD_ID;
        
        if (!channelId) {
            console.warn('No verification channel ID configured');
            return res.json({ success: false, message: 'Channel not configured' });
        }
        
        if (!client.user) {
            console.warn('Bot not connected to Discord');
            return res.json({ success: false, message: 'Bot not connected' });
        }
        
        // Find Discord user by username
        let discordUser = null;
        let actualDiscordId = discordId; // Will be updated to actual ID if username provided
        
        try {
            const guild = await client.guilds.fetch(guildId);
            await guild.members.fetch(); // Fetch all members
            
            // Check if it's a username (not a numeric ID)
            if (isNaN(discordId)) {
                // Search by username
                const member = guild.members.cache.find(m => 
                    m.user.username.toLowerCase() === discordId.toLowerCase() ||
                    m.user.tag.toLowerCase() === discordId.toLowerCase() ||
                    (m.user.globalName && m.user.globalName.toLowerCase() === discordId.toLowerCase())
                );
                
                if (member) {
                    discordUser = member.user;
                    actualDiscordId = member.user.id;
                    console.log(`✓ Found user by username: ${discordUser.tag} (ID: ${actualDiscordId})`);
                } else {
                    console.warn(`User not found with username: ${discordId}`);
                    return res.json({ success: false, message: 'Discord user not found. Make sure you entered your username correctly.' });
                }
            } else {
                // It's a numeric ID, fetch directly
                discordUser = await client.users.fetch(discordId);
                actualDiscordId = discordId;
            }
        } catch (fetchError) {
            console.error('Error finding Discord user:', fetchError.message);
            return res.json({ success: false, message: 'Discord user not found. Make sure you entered your username correctly.' });
        }
        
        // Generate unique verification ID
        const verificationId = `${userId}_${Date.now()}`;
        
        // Store pending verification with awaiting_user_confirm status
        const isReturningUser = verifiedUsers.has(actualDiscordId);
        
        pendingVerifications.set(verificationId, {
            playerName,
            userId,
            robloxUserId,
            discordId: actualDiscordId, // Store the actual Discord ID
            discordUsername: discordId, // Store the original username input
            displayName,
            accountAge,
            timestamp: Date.now(),
            status: 'awaiting_user_confirm',
            isReturningUser // Flag to skip staff notification
        });
        
        // Auto-expire after 5 minutes
        setTimeout(() => {
            const verification = pendingVerifications.get(verificationId);
            if (verification && verification.status !== 'approved' && verification.status !== 'denied') {
                verification.status = 'expired';
                console.log(`Verification ${verificationId} expired`);
            }
        }, 300000);
        
        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
        
        // Try to send DM to the Discord user (already fetched above)
        try {
            console.log(`✓ Sending DM to: ${discordUser.tag}`);
            
            const dmEmbed = new EmbedBuilder()
                .setTitle('🔐 Roblox Verification Request')
                .setDescription('Someone is trying to verify a Roblox account using your Discord username.')
                .setColor(0xff9900)
                .addFields(
                    {
                        name: '👤 Roblox Account',
                        value: `**Username:** ${playerName}\n**Display Name:** ${displayName}\n**User ID:** ${userId}`,
                        inline: false
                    },
                    {
                        name: '⚠️ Important',
                        value: 'If this **IS YOU**, click "✅ Confirm" below.\nIf this is **NOT YOU**, click "❌ Deny" or ignore this message.',
                        inline: false
                    }
                )
                .setTimestamp()
                .setFooter({ text: 'This request will expire in 5 minutes' });
            
            const dmRow = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId(`verify_user_confirm_${verificationId}`)
                        .setLabel('✅ Confirm - This is me!')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId(`verify_user_deny_${verificationId}`)
                        .setLabel('❌ Deny - Not me!')
                        .setStyle(ButtonStyle.Danger)
                );
            
            await discordUser.send({
                embeds: [dmEmbed],
                components: [dmRow]
            });
            
            console.log(`✓ DM sent to Discord user ${discordId}`);
            res.json({ success: true, verificationId, message: 'Confirmation DM sent' });
            
        } catch (dmError) {
            console.error('Failed to send DM to user', discordId, ':', dmError.message);
            console.error('Full error:', dmError);
            // If DM fails, still allow verification but note it
            pendingVerifications.get(verificationId).dmFailed = true;
            res.json({ success: true, verificationId, message: 'DM failed, proceeding anyway' });
        }
        
    } catch (error) {
        console.error('Error sending verification request:', error.message);
        res.json({ success: false, error: error.message });
    }
});

// Check verification status endpoint
app.post('/check-verification-status', (req, res) => {
    try {
        const { verificationId } = req.body;
        
        const verification = pendingVerifications.get(verificationId);
        
        if (!verification) {
            return res.json({ status: 'not_found' });
        }
        
        res.json({ status: verification.status });
        
    } catch (error) {
        console.error('Error checking verification status:', error.message);
        res.json({ status: 'error', error: error.message });
    }
});

// Discord bot ready event
client.once('ready', () => {
    console.log(`✓ Discord Bot logged in as ${client.user.tag}`);
    console.log(`✓ Bot is in ${client.guilds.cache.size} server(s)`);
});

// Handle button interactions
client.on('interactionCreate', async (interaction) => {
    if (interaction.type !== InteractionType.MessageComponent) return;
    
    const customId = interaction.customId;
    const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    
    // Handle user confirmation in DM
    if (customId.startsWith('verify_user_confirm_') || customId.startsWith('verify_user_deny_')) {
        const userAction = customId.startsWith('verify_user_confirm_') ? 'confirmed' : 'denied';
        const verificationId = customId.replace('verify_user_confirm_', '').replace('verify_user_deny_', '');
        
        const verification = pendingVerifications.get(verificationId);
        
        if (!verification) {
            await interaction.reply({
                content: '❌ This verification request has expired.',
                ephemeral: true
            });
            return;
        }
        
        if (userAction === 'denied') {
            // User denied - cancel verification
            verification.status = 'denied';
            await interaction.update({
                components: [] // Remove buttons
            });
            await interaction.followUp({
                content: '❌ You have denied this verification request. No access will be granted.',
                ephemeral: true
            });
            console.log(`User ${interaction.user.tag} denied their own verification`);
            return;
        }
        
        // User confirmed - check if returning/already verified user
        const isAlreadyVerified = verifiedUsers.has(verification.discordId);
        // Set to 'confirmed' so Roblox client knows user confirmed
        verification.status = 'confirmed';
        
        await interaction.update({
            components: [] // Remove buttons from DM
        });
        
        // ALWAYS send confirmation to user
        await interaction.followUp({
            content: isAlreadyVerified 
                ? '✅ Welcome back! You have been automatically verified.'
                : '✅ Confirmed! Your request has been sent to staff for approval.',
            ephemeral: true
        });
        
        // Only send to staff if NEW user (not already verified)
        if (!isAlreadyVerified) {
            // New user - send to staff
            
            // Send to verification channel
            const channelId = process.env.DISCORD_VERIFICATION_CHANNEL_ID;
            const channel = await client.channels.fetch(channelId);
            
            const embed = new EmbedBuilder()
                .setTitle('🔔 New Verification Request')
                .setDescription('✅ User has confirmed this is their account')
                .setColor(0x00ff00)
                .addFields(
                    {
                        name: '👤 Roblox Player',
                        value: `**Username:** ${verification.playerName}\n**Display:** ${verification.displayName}\n**User ID:** ${verification.userId}`,
                        inline: true
                    },
                    {
                        name: '🎮 Account Info',
                        value: `**Account Age:** ${verification.accountAge} days\n**Profile:** [View](https://www.roblox.com/users/${verification.userId}/profile)`,
                        inline: true
                    },
                    {
                        name: '💬 Discord User',
                        value: `**User ID:** ${verification.discordId}\n**Mention:** <@${verification.discordId}>\n**Confirmed:** ✅ Yes`,
                        inline: false
                    }
                )
                .setTimestamp()
                .setFooter({ text: `Verification ID: ${verificationId}` });
            
            const row = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId(`verify_approve_${verificationId}`)
                        .setLabel('✅ Approve')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId(`verify_deny_${verificationId}`)
                        .setLabel('❌ Deny')
                        .setStyle(ButtonStyle.Danger)
                );
            
            await channel.send({
                embeds: [embed],
                components: [row]
            });
            
            console.log(`✓ New verification ${verificationId} confirmed by user, sent to staff`);
        } else {
            console.log(`✓ Returning verified user ${interaction.user.tag} (Discord: ${verification.discordId}) - auto-approved, staff NOT notified`);
        }
    }
    
    // Handle staff approval/denial
    if (customId.startsWith('verify_approve_') || customId.startsWith('verify_deny_')) {
        const action = customId.startsWith('verify_approve_') ? 'approved' : 'denied';
        const verificationId = customId.replace('verify_approve_', '').replace('verify_deny_', '');
        
        console.log(`Verification ${action} by ${interaction.user.tag} for ID: ${verificationId}`);
        
        // Get verification data
        const verification = pendingVerifications.get(verificationId);
        
        if (!verification) {
            await interaction.reply({
                content: '❌ This verification request has expired or was already processed.',
                ephemeral: true
            });
            return;
        }
        
        if (verification.status !== 'pending') {
            await interaction.reply({
                content: `❌ This verification was already ${verification.status}.`,
                ephemeral: true
            });
            return;
        }
        
        // Update status
        verification.status = action;
        
        // If approved, add to verified users list
        if (action === 'approved') {
            verifiedUsers.set(verification.discordId, {
                robloxUsername: verification.playerName,
                robloxUserId: verification.robloxUserId,
                approvedAt: new Date(),
                approvedBy: interaction.user.tag
            });
            console.log(`✓ User ${verification.discordId} added to verified list`);
        }
        
        // Update the message
        const updatedEmbed = interaction.message.embeds[0];
        updatedEmbed.color = action === 'approved' ? 0x00ff00 : 0xff0000;
        updatedEmbed.title = action === 'approved' ? '✅ Verification Approved' : '❌ Verification Denied';
        
        await interaction.update({
            embeds: [updatedEmbed],
            components: [] // Remove buttons
        });
        
        // Send confirmation
        await interaction.followUp({
            content: `${action === 'approved' ? '✅' : '❌'} Verification ${action} by ${interaction.user}`,
            ephemeral: false
        });
        
        // Send DM to user
        try {
            const discordUser = await client.users.fetch(verification.discordId);
            const resultEmbed = new EmbedBuilder()
                .setTitle(action === 'approved' ? '✅ Verification Approved!' : '❌ Verification Denied')
                .setDescription(action === 'approved' 
                    ? `Your Roblox account **${verification.playerName}** has been verified! You now have access in-game.`
                    : `Your verification request for **${verification.playerName}** was denied by staff.`)
                .setColor(action === 'approved' ? 0x00ff00 : 0xff0000);
            
            await discordUser.send({ embeds: [resultEmbed] });
        } catch (dmError) {
            console.warn('Could not send result DM to user:', dmError.message);
        }
        
        console.log(`✓ Verification ${verificationId} ${action} by ${interaction.user.tag}`);
    }
});

// Get verified users endpoint (for Roblox to check)
app.get('/verified-users/:discordId', (req, res) => {
    try {
        const { discordId } = req.params;
        const verifiedUser = verifiedUsers.get(discordId);
        
        if (verifiedUser) {
            res.json({ verified: true, user: verifiedUser });
        } else {
            res.json({ verified: false });
        }
    } catch (error) {
        console.error('Error checking verified user:', error.message);
        res.json({ verified: false, error: error.message });
    }
});

// Start Express server
app.listen(PORT, () => {
    console.log(`API server running on port ${PORT}`);
});

// Login to Discord
client.login(DISCORD_BOT_TOKEN)
    .then(() => console.log('Connecting to Discord...'))
    .catch(err => console.error('Failed to login to Discord:', err));

// Export for potential use
module.exports = { app, client, pendingVerifications };
